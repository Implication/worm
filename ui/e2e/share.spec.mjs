// Share lane E2E (worm#149): the acceptance evidence, live against a real
// Spin server + Chromium.
//
// Proves:
//   1. A scene link reopens the starting composition: seed, theme, weather
//      and camera pose reproduce; free cam owns the pose; the round-trip
//      through the product's own builder parses back identically.
//   2. Postcard export is explicit and local: a real button click downloads
//      a NONBLANK PNG at the canvas dimensions; the copy actions land on the
//      clipboard; ZERO upload-shaped requests fire during export; gameplay
//      state (seed/theme/weather/pose/chronicle/ledger/feed) is untouched.
//   3. Fresh-context match: two fresh contexts booting the SAME link with a
//      pinned render clock produce PIXEL-IDENTICAL postcards.
//   4. Malformed / future-version / extreme-coordinate / unsupported-theme
//      links never break the boot: stable error codes, clamped poses,
//      dropped fields and a visible toast.
//   5. Portrait viewport → portrait postcard.
//   6. The 2D fallback captures the game canvas, and old routes
//      (?renderer=2d, ?endless=1) coexist with ?scene=.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/worm.mjs";
import {
  bootWormPage,
  makeFrozenRafInitScript,
  makeSeededRandomInitScript,
} from "./lib/spin-harness.mjs";
import { decodePNG, pngStats } from "../scripts/visual-png.mjs";
import {
  SCENE_ERRORS,
  SCENE_LINK_PARAM,
  SCENE_POSE_RANGES,
  buildSceneLinkUrl,
  encodeBase64Url,
  parseSceneLink,
} from "../src/share-link.js";

const OUT = process.env.WORM_E2E_OUT || ".";
const VIEWPORT = { width: 1280, height: 800 };
// Deterministic render clock shared by every fresh-context capture.
const STEP_N = 60;
const STEP_T0 = 1000;
const CAP_TS = STEP_T0 + STEP_N * 16.7 + 0.4;

/** @param {string} dataUrl */
function dataUrlToBuf(dataUrl) {
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

/** The persistent toast text (showToast keeps textContent after hiding). */
async function toastText(page) {
  return page.evaluate(() => document.getElementById("toast-msg").textContent);
}

/** Gameplay-state fingerprint for the "unchanged after export" assertion.
 *  cameraPose.position is EXCLUDED: capture renders advance shake decay, a
 *  visual-only counter — az/el/dist/target/owner are the composition. */
async function gameplayFingerprint(page) {
  return page.evaluate(() => {
    const d = window.__voxelDebug();
    const s = window.__sandboxDebug();
    return {
      theme: d.theme,
      weather: d.weather,
      owner: d.cameraPose ? d.cameraPose.owner : null,
      az: d.cameraPose ? d.cameraPose.az : null,
      el: d.cameraPose ? d.cameraPose.el : null,
      dist: d.cameraPose ? d.cameraPose.dist : null,
      target: d.cameraPose ? { ...d.cameraPose.target } : null,
      seed: s ? s.seed : null,
      chron: window.__chronicle().recent.length,
      ledger: window.__ledger().recent.length,
      feed: window.__worldFeed().count,
    };
  });
}

/** Upload-shaped request monitor: POST/PUT/PATCH or any non-loopback origin. */
function monitorUploads(page, spinServer) {
  const hits = [];
  const onReq = (req) => {
    const method = req.method();
    const url = req.url();
    if (method === "POST" || method === "PUT" || method === "PATCH") hits.push(`${method} ${url}`);
    else if (!url.startsWith(spinServer.baseUrl) && !url.startsWith("data:") && !url.startsWith("blob:")) {
      hits.push(`${method} ${url}`);
    }
  };
  page.on("request", onReq);
  return () => { page.off("request", onReq); return hits; };
}

test.describe("share: frozen deterministic lane", () => {
  test.use({ freezeRaf: true, seededRandom: true });

  test("scene link reopens the starting composition", async ({ page, bootWorm }) => {
    const link = buildSceneLinkUrl({
      seed: 1337, theme: "CYBER", weather: "SNOWSTORM",
      az: 0.66, el: 0.72, dist: 46, tx: 0, ty: 2, tz: -8,
    });
    await bootWorm(link, { require3d: true });

    const dbg = await page.evaluate(() => window.__voxelDebug());
    expect(dbg.mode).toBe("3d");
    expect(dbg.theme).toBe("CYBER");
    expect(dbg.weather).toBe("SNOWSTORM");

    const seed = await page.evaluate(() => window.__sandboxDebug().seed);
    expect(seed).toBe(1337);

    // Free cam owns the saved composition (the same ownership path as the
    // Free Cam button / bookmark freeze).
    const pose = dbg.cameraPose;
    expect(pose.owner).toBe("free");
    expect(pose.free).toBe(true);
    expect(pose.az).toBeCloseTo(0.66, 6);
    expect(pose.el).toBeCloseTo(0.72, 6);
    expect(pose.dist).toBeCloseTo(46, 6);
    expect(pose.target).toEqual({ x: 0, y: 2, z: -8 });
    expect(await page.evaluate(() => document.getElementById("btn-freecam").textContent)).toBe("Free Cam: On");

    // Round-trip: the product's own builder re-emits the same scene.
    const built = await page.evaluate(() => window.__shareSceneLink());
    const parsed = parseSceneLink(new URL(built).search);
    expect(parsed && parsed.ok).toBe(true);
    /** @type {any} */ (parsed);
    expect(parsed.scene.seed).toBe(1337);
    expect(parsed.scene.theme).toBe("CYBER");
    expect(parsed.scene.weather).toBe("SNOWSTORM");
    expect(parsed.scene.pose.az).toBeCloseTo(0.66, 6);
    expect(parsed.scene.pose.el).toBeCloseTo(0.72, 6);
    expect(parsed.scene.pose.dist).toBeCloseTo(46, 6);
    expect(parsed.scene.pose.target).toEqual({ x: 0, y: 2, z: -8 });

    await page.screenshot({ path: join(OUT, "share-scene-boot.png") });
  });

  test("postcard download + copy are explicit, local and leave gameplay untouched", async ({ page, context, bootWorm, spinServer }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: spinServer.baseUrl });
    // The link carries a pose: free cam owns a STATIC composition, so the
    // export's capture renders cannot drift the fingerprint (under the follow
    // owner every render eases the target toward the worm head).
    await bootWorm(buildSceneLinkUrl({
      seed: 4242, theme: "CYBER", weather: "CLEAR",
      az: 0.66, el: 0.72, dist: 46, tx: 0, ty: 2, tz: -8,
    }), { require3d: true });
    // Let the baked feed's weather front settle BEFORE the fingerprint: the
    // front is world narrative (not export-caused), and both snapshots must
    // observe the same post-front state for the invariance claim to be honest.
    await page.waitForTimeout(600);
    await page.evaluate((t0) => window.__voxelStep(30, 1 / 60, t0), STEP_T0);

    const before = await gameplayFingerprint(page);

    // --- Download postcard: a real click, a real download, a real PNG ---
    const stopMonitor = monitorUploads(page, spinServer);
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 20000 }),
      page.click("#btn-share-postcard"),
    ]);
    expect(download.suggestedFilename()).toBe("worm-postcard-4242-CYBER.png");
    const dlPath = join(OUT, "share-postcard-download.png");
    await download.saveAs(dlPath);
    const dlImg = decodePNG(readFileSync(dlPath));
    const dims = await page.evaluate(() => {
      const c = document.getElementById("voxel-canvas");
      return { w: c.width, h: c.height };
    });
    expect(dlImg.width).toBe(dims.w);
    expect(dlImg.height).toBe(dims.h);
    const dlStats = pngStats(dlImg);
    expect(dlStats.uniqueColors).toBeGreaterThan(8); // nonblank: a rendered scene, not a flat fill

    // --- Copy postcard: image lands on the clipboard ---
    await page.click("#btn-share-postcard-copy");
    // polling: 200 — the default rAF polling never fires under the frozen-rAF
    // init script (same reason the harness boot waits pin a timer poll).
    try {
      await page.waitForFunction(
        () => document.getElementById("toast-msg").textContent.includes("Postcard copied"),
        null, { timeout: 10000, polling: 200 },
      );
    } catch (e) {
      // Diagnostic: surface the actual copy outcome toast on failure.
      console.log("IMG-COPY TOAST:", await page.evaluate(() => document.getElementById("toast-msg").textContent));
      throw e;
    }
    const clipTypes = await page.evaluate(async () => {
      const items = await navigator.clipboard.read();
      return items.map((i) => i.types);
    });
    expect(clipTypes.some((types) => types.includes("image/png"))).toBe(true);

    // --- Copy scene link: text lands on the clipboard and parses back ---
    await page.click("#btn-share-link");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain(`${SCENE_LINK_PARAM}=`);
    const rt = parseSceneLink(new URL(copied).search);
    expect(rt && rt.ok).toBe(true);
    /** @type {any} */ (rt);
    expect(rt.scene.seed).toBe(4242);
    expect(rt.scene.theme).toBe("CYBER");

    // --- Gameplay state unchanged after export ---
    const after = await gameplayFingerprint(page);
    expect(after).toEqual(before);
    // The monitor stays armed across ALL export actions (download + both
    // copies): zero upload-shaped requests for the whole lane.
    const uploadHits = stopMonitor();
    expect(uploadHits).toEqual([]);

    await page.screenshot({ path: join(OUT, "share-postcard-export.png") });
  });

  test("the same link reopens a matching initial view in a fresh context", async ({ page, browser, bootWorm, spinServer }) => {
    const link = buildSceneLinkUrl({
      seed: 2024, theme: "CYBER", weather: "CLEAR",
      az: 0.4, el: 0.6, dist: 40, tx: 1, ty: 0, tz: -2,
    });
    // Context A: the fixture page (frozen rAF + seeded random via describe).
    await bootWorm(link, { require3d: true });

    // Context B: a genuinely fresh context with the identical harness setup.
    const ctxB = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    await ctxB.route("**/api/world/**", (route) => route.abort());
    await ctxB.addInitScript(makeSeededRandomInitScript(0x5eed128));
    await ctxB.addInitScript(makeFrozenRafInitScript());
    const pageB = await ctxB.newPage();
    await bootWormPage(pageB, `${spinServer.baseUrl}${link}`, { require3d: true });

    // Same deterministic render clock in both contexts, then capture.
    const capA = await page.evaluate(([n, dt, t0, ts]) => {
      window.__voxelStep(n, dt, t0);
      return window.__postcardCapture({ ts, dt });
    }, [STEP_N, 1 / 60, STEP_T0, CAP_TS]);
    const capB = await pageB.evaluate(([n, dt, t0, ts]) => {
      window.__voxelStep(n, dt, t0);
      return window.__postcardCapture({ ts, dt });
    }, [STEP_N, 1 / 60, STEP_T0, CAP_TS]);

    expect(capA.ok).toBe(true);
    expect(capB.ok).toBe(true);
    /** @type {any} */ (capA);
    /** @type {any} */ (capB);
    expect(capA.width).toBe(capB.width);
    expect(capA.height).toBe(capB.height);
    // PIXEL-IDENTICAL: the same link reopens the same starting view.
    const imgA = decodePNG(dataUrlToBuf(capA.dataUrl));
    const imgB = decodePNG(dataUrlToBuf(capB.dataUrl));
    expect(imgA.width).toBe(imgB.width);
    expect(imgA.height).toBe(imgB.height);
    expect(Buffer.compare(imgA.data, imgB.data)).toBe(0);
    expect(pngStats(imgA).uniqueColors).toBeGreaterThan(8); // nonblank

    await page.screenshot({ path: join(OUT, "share-match-a.png") });
    await pageB.screenshot({ path: join(OUT, "share-match-b.png") });
    await ctxB.close();
  });

  test("malformed, future-version, extreme and unsupported links stay healthy", async ({ page, bootWorm }) => {
    // Boot with a malformed payload: normal boot + a visible ignore note.
    await bootWorm(`/?${SCENE_LINK_PARAM}=%25%25not-base64`, { require3d: true });
    expect(await toastText(page)).toContain("Scene link ignored");
    const healthy = await page.evaluate(() => window.__voxelDebug());
    expect(healthy.ready).toBe(true);
    expect(healthy.mode).toBe("3d");
    await page.evaluate(() => window.__voxelStep(10, 1 / 60, 10));
    const afterStep = await page.evaluate(() => window.__voxelDebug());
    expect(afterStep.drawCalls).toBeGreaterThan(0); // the world still renders
    await page.screenshot({ path: join(OUT, "share-malformed-boot.png") });

    // Future version: a hard reject with a stable code (never a guess).
    const future = await page.evaluate((p) => window.__shareApplySceneLink(p),
      `?${SCENE_LINK_PARAM}=${encodeBase64Url(JSON.stringify({ v: 99, seed: 1 }))}`);
    expect(future.ok).toBe(false);
    /** @type {any} */ (future);
    expect(future.error.code).toBe(SCENE_ERRORS.UNSUPPORTED_VERSION);

    // Malformed mid-session: same stable code, boot untouched.
    const bad = await page.evaluate((p) => window.__shareApplySceneLink(p),
      `?${SCENE_LINK_PARAM}=!!!junk`);
    expect(bad.ok).toBe(false);
    /** @type {any} */ (bad);
    expect(bad.error.code).toBe(SCENE_ERRORS.BAD_PAYLOAD);

    // Extreme coordinates + unsupported theme: clamped pose, dropped field,
    // visible toast — the camera never receives absurd values.
    const extreme = await page.evaluate((p) => window.__shareApplySceneLink(p),
      `?${SCENE_LINK_PARAM}=${encodeBase64Url(JSON.stringify({
        v: 1, seed: 77, theme: "NOT_A_THEME",
        az: 1e9, el: 99, dist: 9999, tx: 1e300, ty: -1e300, tz: 5,
      }))}`);
    expect(extreme.ok).toBe(true);
    /** @type {any} */ (extreme);
    expect(extreme.dropped).toContain("theme NOT_A_THEME");
    const pose = await page.evaluate(() => window.__voxelDebug().cameraPose);
    expect(pose.az).toBe(SCENE_POSE_RANGES.az[1]); // clamped, not 1e9
    expect(pose.el).toBeGreaterThanOrEqual(0.32);
    expect(pose.el).toBeLessThanOrEqual(1.25);
    expect(pose.dist).toBeGreaterThanOrEqual(9);
    expect(pose.dist).toBeLessThanOrEqual(160);
    expect(Math.abs(pose.target.x)).toBeLessThanOrEqual(SCENE_POSE_RANGES.target[1]);
    expect(Math.abs(pose.target.y)).toBeLessThanOrEqual(SCENE_POSE_RANGES.target[1]);
    expect(Number.isFinite(pose.target.z)).toBe(true);
    const dbgAfter = await page.evaluate(() => window.__voxelDebug());
    expect(dbgAfter.theme).toBe("CYBER"); // unsupported theme dropped → default rides
    expect(await page.evaluate(() => window.__sandboxDebug().seed)).toBe(77);
    expect(await toastText(page)).toContain("ignored theme NOT_A_THEME");
    await page.screenshot({ path: join(OUT, "share-extreme-applied.png") });

    // Unsupported weather resolves to the theme's roster with a visible note.
    const resolved = await page.evaluate((p) => window.__shareApplySceneLink(p),
      `?${SCENE_LINK_PARAM}=${encodeBase64Url(JSON.stringify({ v: 1, seed: 88, theme: "ARCTIC", weather: "LAVARAIN" }))}`);
    expect(resolved.ok).toBe(true);
    /** @type {any} */ (resolved);
    expect(resolved.notes.join(" ")).toContain("unsupported for ARCTIC");
    const dbgResolved = await page.evaluate(() => window.__voxelDebug());
    expect(dbgResolved.theme).toBe("ARCTIC");
    expect(dbgResolved.weather).toBe("SNOW"); // ARCTIC's weatherHint roster
    expect(await toastText(page)).toContain("unsupported for ARCTIC");
  });

  test("portrait viewport captures a portrait postcard", async ({ page, bootWorm }) => {
    await bootWorm(buildSceneLinkUrl({ seed: 9, theme: "CYBER" }), { require3d: true });
    await page.setViewportSize({ width: 900, height: 1200 });
    await page.waitForTimeout(300); // ResizeObserver → resizeCanvas (DOM events run under frozen rAF)
    await page.evaluate(() => window.__voxelStep(10, 1 / 60, 20));
    const cap = await page.evaluate(() => window.__postcardCapture({ ts: 200, dt: 1 / 60 }));
    expect(cap.ok).toBe(true);
    /** @type {any} */ (cap);
    expect(cap.width).toBeLessThan(cap.height); // portrait
    const img = decodePNG(dataUrlToBuf(cap.dataUrl));
    expect(img.width).toBe(cap.width);
    expect(img.height).toBe(cap.height);
    expect(pngStats(img).uniqueColors).toBeGreaterThan(8); // nonblank
    await page.screenshot({ path: join(OUT, "share-portrait.png") });
  });
});

test.describe("share: live lane", () => {
  test("2D fallback captures the game canvas and old routes coexist", async ({ page, bootWorm }) => {
    const link = buildSceneLinkUrl({ seed: 555, theme: "CYBER" });
    // Old routes ride alongside: ?renderer=2d picks the fallback, ?endless=1
    // still seeds deathless play, ?scene= still pins the world.
    await bootWorm(`${link}&renderer=2d&endless=1`);
    const mode = await page.evaluate(() => window.__voxelDebug().mode);
    expect(mode).toBe("2d");
    expect(await page.evaluate(() => document.getElementById("btn-endless").textContent)).toBe("Endless: On");
    // 2D mode has no voxel sandbox probe — the seed input is the contract.
    expect(await page.evaluate(() => document.getElementById("sandbox-seed").value)).toBe("555");
    await page.waitForTimeout(700); // live drawGame frames paint the fallback canvas
    const cap = await page.evaluate(() => window.__postcardCapture());
    expect(cap.ok).toBe(true);
    /** @type {any} */ (cap);
    expect(cap.canvasId).toBe("game-canvas"); // never the hidden 3D canvas
    const img = decodePNG(dataUrlToBuf(cap.dataUrl));
    expect(img.width).toBe(cap.width);
    expect(img.height).toBe(cap.height);
    expect(pngStats(img).uniqueColors).toBeGreaterThan(8); // nonblank
    await page.screenshot({ path: join(OUT, "share-2d-postcard.png") });
  });
});