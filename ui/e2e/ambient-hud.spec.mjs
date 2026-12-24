// Ambient HUD contracts (worm#123: A1–A9) running in parallel via @playwright/test.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/worm.mjs";

const IDLE_SHORT_MS = 800;
const IDLE_PARAM_MS = 1200;
const SETTLE_MS = 1200;
const SHOT_DIR = process.env.WORM_E2E_OUT || null;

test.use({ seededRandom: true, countIntervals: true });

const probeAmbient = (page) => page.evaluate(() => window.__ambientHud());
const intervalStats = (page) => page.evaluate(() => window.__intervalStats());
const probeObserve = (page) => page.evaluate(() => {
  const o = window.__voxelDebug().observe;
  return !!(o && o.active);
});

const probeDom = (page) => page.evaluate(() => {
  const header = document.querySelector("header.w-header");
  const dock = document.getElementById("side-dock");
  const focusSel = "button, input, select, textarea, a[href], [tabindex]";
  const visibleFocusables = [];
  for (const root of [header, dock]) {
    if (!root) continue;
    for (const el of root.querySelectorAll(focusSel)) {
      if (el.getClientRects().length > 0) visibleFocusables.push(el.id || el.tagName);
    }
  }
  const ae = document.activeElement;
  const dbg = window.__voxelDebug();
  const pop = document.getElementById("quick-settings");
  const tabOn = document.querySelector("[data-dock-tab][aria-selected='true']");
  return {
    bodyHidden: document.body.classList.contains("ambient-hidden"),
    headerDisplay: header ? getComputedStyle(header).display : "missing",
    dockDisplay: dock ? getComputedStyle(dock).display : "missing",
    headerInert: header ? header.inert : null,
    dockInert: dock ? dock.inert : null,
    headerAria: header ? header.getAttribute("aria-hidden") : null,
    dockAria: dock ? dock.getAttribute("aria-hidden") : null,
    visibleFocusables,
    focusInChrome: !!(ae && ((header && header.contains(ae)) || (dock && dock.contains(ae)))),
    selectedTab: tabOn ? tabOn.dataset.dockTab : null,
    dockCollapsed: dock ? dock.classList.contains("dock-collapsed") : null,
    popoverOpen: !!(pop && (pop.matches(":popover-open") || pop.classList.contains(":popover-open"))),
    observeActive: !!(dbg.observe && dbg.observe.active),
    plannerMotion: dbg.observe && dbg.observe.motion ? dbg.observe.motion : null,
    seed: (document.getElementById("sandbox-seed") || {}).value ?? null,
    liveSeed: window.__sandboxState().seed,
  };
});

async function canvasCenter(page) {
  return page.evaluate(() => {
    const canvases = [...document.querySelectorAll("canvas")];
    const c = canvases.find((el) => el.getBoundingClientRect().width > 0) || canvases[0];
    const r = c.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
}

async function bootAmbient(page, bootWorm, { path = "/", setIdle = true } = {}) {
  await bootWorm(path, { require3d: true });
  if (setIdle) {
    await page.evaluate((ms) => window.__ambientHud({ idleMs: ms }), IDLE_SHORT_MS);
  }
  await page.waitForTimeout(SETTLE_MS);
  const dom = await probeDom(page);
  // worm#365: boot rolls a fresh world seed — the seed input must mirror the
  // live seed (never show a stale hardcoded default).
  if (dom.seed !== null) expect(dom.seed).toBe(String(dom.liveSeed));
}

async function waitAmbient(page, state, timeout = 20_000) {
  await expect.poll(async () => (await probeAmbient(page)).state, { timeout }).toBe(state);
}

async function waitObserve(page, active, timeout = 10_000) {
  await expect.poll(() => probeObserve(page), { timeout }).toBe(active);
}

async function tapOrClick(page, locator, touch) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (touch) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  else await locator.click();
}

async function enterObserve(page, { touch }) {
  const dom0 = await probeDom(page);
  if (dom0.dockCollapsed) {
    await tapOrClick(page, page.locator("#btn-dock-toggle"), touch);
    await expect.poll(async () => (await probeDom(page)).dockCollapsed).toBe(false);
  }
  await tapOrClick(page, page.locator("#tab-lab"), touch);
  await expect.poll(async () => (await probeDom(page)).selectedTab).toBe("lab");
  await expect(page.locator("#btn-spectator")).toBeVisible();
  await tapOrClick(page, page.locator("#btn-spectator"), touch);
}

async function exitObserveViaButton(page, { touch }) {
  await tapOrClick(page, page.locator("#btn-spectator"), touch);
}

function assertHiddenDom(dom) {
  expect(dom.bodyHidden).toBe(true);
  expect(dom.headerDisplay).toBe("none");
  expect(dom.dockDisplay).toBe("none");
  expect(dom.headerInert).toBe(true);
  expect(dom.dockInert).toBe(true);
  expect(dom.headerAria).toBe("true");
  expect(dom.dockAria).toBe("true");
  expect(dom.visibleFocusables).toEqual([]);
  expect(dom.focusInChrome).toBe(false);
  expect(dom.observeActive).toBe(true);
}

function assertRestoredDom(dom, expected) {
  expect(dom.bodyHidden).toBe(false);
  expect(dom.headerDisplay).not.toBe("none");
  expect(dom.dockDisplay).not.toBe("none");
  expect(dom.headerInert).toBe(false);
  expect(dom.dockInert).toBe(false);
  expect(dom.selectedTab).toBe(expected.selectedTab);
  expect(dom.dockCollapsed).toBe(expected.dockCollapsed);
}

async function maybeShot(page, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(SHOT_DIR, name) });
}

test.describe("ambient-hud", () => {
  test("desktop-keyboard: arm, idle-hide, focus block, Tab wake, Escape restore", async ({ page, bootWorm }) => {
    await bootAmbient(page, bootWorm);
    const baseline = await intervalStats(page);

    const before = await intervalStats(page);
    await enterObserve(page, { touch: false });
    await waitObserve(page, true);
    await expect.poll(async () => (await probeAmbient(page)).active).toBe(true);
    let amb = await probeAmbient(page);
    expect(amb.timerArmed).toBe(true);
    expect(amb.state).toBe("visible");
    expect((await intervalStats(page)).live - before.live).toBe(1);

    await waitAmbient(page, "hidden");
    amb = await probeAmbient(page);
    expect(amb.hideCount).toBe(1);
    assertHiddenDom(await probeDom(page));
    await maybeShot(page, "desktop-keyboard-hidden-hud.png");

    const c = await canvasCenter(page);
    await page.mouse.click(c.x, c.y);
    await waitAmbient(page, "visible");
    expect(await probeObserve(page)).toBe(true);

    await page.evaluate(() => document.getElementById("btn-settings").focus());
    await page.waitForTimeout(IDLE_SHORT_MS + 1600);
    expect((await probeAmbient(page)).state).toBe("visible");
    expect((await probeDom(page)).bodyHidden).toBe(false);

    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
    await waitAmbient(page, "hidden");

    await page.keyboard.press("Tab");
    await waitAmbient(page, "visible");
    await page.keyboard.press("Escape");
    await waitAmbient(page, "off");
    await waitObserve(page, false);

    amb = await probeAmbient(page);
    expect(amb.timerArmed).toBe(false);
    expect(amb.exitCount).toBe(1);
    expect((await intervalStats(page)).live).toBe(baseline.live);
    assertRestoredDom(await probeDom(page), { selectedTab: "lab", dockCollapsed: false });
    await maybeShot(page, "desktop-keyboard-restored-hud.png");
  });

  test("desktop-swallow: first wake click is swallowed, second activates control", async ({ page, bootWorm }) => {
    await bootAmbient(page, bootWorm);
    const box = await page.locator("#btn-settings").boundingBox();
    expect(box).not.toBeNull();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;

    await enterObserve(page, { touch: false });
    await waitObserve(page, true);
    await waitAmbient(page, "hidden");
    await page.evaluate(() => window.__ambientHud({ idleMs: 60_000 }));

    await page.mouse.click(cx, cy);
    await waitAmbient(page, "visible");
    const woke = await probeDom(page);
    expect(woke.popoverOpen).toBe(false);
    expect(woke.observeActive).toBe(true);
    await maybeShot(page, "desktop-swallow-woke.png");

    await page.mouse.click(cx, cy);
    await expect.poll(async () => (await probeDom(page)).popoverOpen).toBe(true);
    await maybeShot(page, "desktop-swallow-activated.png");

    const c = await canvasCenter(page);
    await page.mouse.click(c.x, c.y);
    await page.keyboard.press("Escape");
    await waitAmbient(page, "off");
  });

  test.describe("mobile portrait touch", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test("mobile-portrait: touch entry, swallow wake tap, touch exit", async ({ page, bootWorm }) => {
      await bootAmbient(page, bootWorm);
      const baseline = await intervalStats(page);
      const set = await page.locator("#btn-settings").boundingBox();
      expect(set).not.toBeNull();
      const sx = set.x + set.width / 2;
      const sy = set.y + set.height / 2;

      const before = await intervalStats(page);
      await enterObserve(page, { touch: true });
      await waitObserve(page, true);
      await expect.poll(async () => (await probeAmbient(page)).active).toBe(true);
      expect((await intervalStats(page)).live - before.live).toBe(1);

      await waitAmbient(page, "hidden");
      assertHiddenDom(await probeDom(page));
      await maybeShot(page, "mobile-portrait-hidden.png");
      await page.evaluate(() => window.__ambientHud({ idleMs: 60_000 }));

      await page.touchscreen.tap(sx, sy);
      await waitAmbient(page, "visible");
      const woke = await probeDom(page);
      expect(woke.popoverOpen).toBe(false);
      expect(woke.observeActive).toBe(true);

      await page.touchscreen.tap(sx, sy);
      await expect.poll(async () => (await probeDom(page)).popoverOpen).toBe(true);
      await maybeShot(page, "mobile-portrait-swallow.png");

      const c = await canvasCenter(page);
      await page.touchscreen.tap(c.x, c.y);
      await page.waitForTimeout(300);
      await exitObserveViaButton(page, { touch: true });
      await waitAmbient(page, "off");
      await waitObserve(page, false);
      expect((await intervalStats(page)).live).toBe(baseline.live);
      assertRestoredDom(await probeDom(page), { selectedTab: "lab", dockCollapsed: false });
      await maybeShot(page, "mobile-portrait-restored.png");
    });

    test("mobile-background: visibilitychange does not wake or drop poll timer", async ({ page, bootWorm }) => {
      await bootAmbient(page, bootWorm);
      await enterObserve(page, { touch: true });
      await waitObserve(page, true);
      await waitAmbient(page, "hidden");

      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForTimeout(1600);
      let amb = await probeAmbient(page);
      expect(amb.state).toBe("hidden");
      expect(amb.timerArmed).toBe(true);

      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForTimeout(400);
      expect((await probeAmbient(page)).state).toBe("hidden");

      const c = await canvasCenter(page);
      await page.mouse.click(c.x, c.y);
      await waitAmbient(page, "visible");
      expect(await probeObserve(page)).toBe(true);
      await page.keyboard.press("Escape");
      await waitAmbient(page, "off");
    });
  });

  test.describe("mobile landscape touch", () => {
    test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });

    test("mobile-landscape: touch hide, tap wake, touch exit", async ({ page, bootWorm }) => {
      await bootAmbient(page, bootWorm);
      await enterObserve(page, { touch: true });
      await waitObserve(page, true);
      await waitAmbient(page, "hidden");
      assertHiddenDom(await probeDom(page));
      await maybeShot(page, "mobile-landscape-hidden.png");
      await page.evaluate(() => window.__ambientHud({ idleMs: 60_000 }));

      const c = await canvasCenter(page);
      await page.touchscreen.tap(c.x, c.y);
      await waitAmbient(page, "visible");
      expect(await probeObserve(page)).toBe(true);
      await expect(page.locator("#btn-spectator")).toBeVisible();
      await exitObserveViaButton(page, { touch: true });
      await waitAmbient(page, "off");
      assertRestoredDom(await probeDom(page), { selectedTab: "lab", dockCollapsed: false });
      await maybeShot(page, "mobile-landscape-restored.png");
    });
  });

  test("ten-cycles: ?ambientIdle honored and zero timer accumulation over 10 cycles", async ({ page, bootWorm }) => {
    await bootAmbient(page, bootWorm, { path: `/?ambientIdle=${IDLE_PARAM_MS}`, setIdle: false });
    expect((await probeAmbient(page)).idleMs).toBe(IDLE_PARAM_MS);
    await page.evaluate((ms) => window.__ambientHud({ idleMs: ms }), IDLE_SHORT_MS);

    await enterObserve(page, { touch: false });
    await waitObserve(page, true);
    await page.keyboard.press("Escape");
    await waitAmbient(page, "off");

    const counters = await probeAmbient(page);
    const baseline = await intervalStats(page);

    for (let i = 1; i <= 10; i++) {
      const before = await intervalStats(page);
      await page.click("#btn-spectator");
      await waitObserve(page, true);
      await expect.poll(async () => (await probeAmbient(page)).active).toBe(true);
      expect((await intervalStats(page)).live - before.live).toBe(1);

      await waitAmbient(page, "hidden");
      expect((await probeAmbient(page)).hideCount).toBe(i);

      await page.keyboard.press("Escape");
      await waitAmbient(page, "off");
      await waitObserve(page, false);
      expect((await intervalStats(page)).live).toBe(before.live);

      const amb = await probeAmbient(page);
      expect(amb.enterCount).toBe(counters.enterCount + i);
      expect(amb.exitCount).toBe(counters.exitCount + i);
      expect(amb.timerArmed).toBe(false);
    }

    expect((await intervalStats(page)).live).toBe(baseline.live);
    const dom = await probeDom(page);
    expect(dom.bodyHidden).toBe(false);
    expect(dom.selectedTab).toBe("lab");
  });

  for (const reduced of [false, true]) {
    const tag = reduced ? "reduced-on" : "reduced-off";
    test.describe(tag, () => {
      test.use({ reducedMotion: reduced ? "reduce" : "no-preference" });

      test(`${tag}: respects prefers-reduced-motion live and keeps chrome hidden`, async ({ page, bootWorm }) => {
        await bootAmbient(page, bootWorm);
        await enterObserve(page, { touch: false });
        await waitObserve(page, true);
        await waitAmbient(page, "hidden");

        const dom = await probeDom(page);
        if (dom.plannerMotion !== null) {
          expect(dom.plannerMotion).toBe(reduced ? "reduced" : "full");
        }
        for (let i = 1; i <= 3; i++) {
          await maybeShot(page, `${tag}-frame${i}.png`);
          expect((await probeAmbient(page)).state).toBe("hidden");
          await page.waitForTimeout(800);
        }
        await page.keyboard.press("Escape");
        await waitAmbient(page, "off");
        assertRestoredDom(await probeDom(page), { selectedTab: "lab", dockCollapsed: false });
      });
    });
  }
});
