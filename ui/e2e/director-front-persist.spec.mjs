// Director-front persistence contracts (worm#217) running in parallel via @playwright/test.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./fixtures/worm.mjs";

const LEDGER_A = 2120; // CYBER rolls METEORS
const LEDGER_B = 2114; // CYBER rolls FIREFLIES (AURORA is the baseline)
const LEDGER_C = 2130; // fresh ledger for expired-while-away
const EXPIRY_SPEED = 4;
const EXPIRY_SLEEP_MS = 8_000;

const SHOT_DIR = process.env.WORM_E2E_OUT || null;

test.use({ freezeRaf: true });

const weather = (page) => page.evaluate(() => window.__weatherState());
const step = (page, n = 1) => page.evaluate((k) => window.__stepWorm(k), n);
const forceFront = (page) => page.evaluate(() => window.__directorForce("WEATHER_FRONT"));

async function enterSandbox(page, bootWorm, seed) {
  // worm#365: boot re-rolls the world seed and the mode flip re-rolls again —
  // settle the mode first, then pin the ledger seed through the production
  // control (the only explicit-seed path).
  const st = await page.evaluate(() => window.__sandboxState());
  if (!st.on) await page.click("#btn-sandbox");
  await page.fill("#sandbox-seed", String(seed));
  await page.click("#btn-sandbox-seed");
  await bootWorm.settleUi();
  const after = await page.evaluate(() => window.__sandboxState());
  expect(after.on).toBe(true);
  expect(after.seed).toBe(seed | 0);
}

async function switchLedger(page, seed) {
  await page.fill("#sandbox-seed", String(seed));
  await page.click("#btn-sandbox-seed");
  await step(page, 1);
}

async function clickTheme(page, theme) {
  await page.click(`[data-attr="theme"] [data-val="${theme}"]`);
}

function assertWeatherSync(w, expected, frontWeather) {
  expect(w.weather).toBe(expected);
  expect(w.pill).toBe(expected);
  expect(w.menuSelection).toBe(expected);
  if (frontWeather === null) {
    expect(w.activeFront).toBeNull();
  } else {
    expect(w.activeFront?.weather).toBe(frontWeather);
  }
}

async function maybeShot(page, bootWorm, name) {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await bootWorm.settleUi();
  await page.screenshot({ path: join(SHOT_DIR, name) });
}

test.describe("director-front persistence", () => {
  test("S1: theme round-trip preserves live METEORS front across GARDEN and VOLCANO fallback", async ({ page, bootWorm }) => {
    await bootWorm("/");
    await enterSandbox(page, bootWorm, LEDGER_A);

    const fired = await forceFront(page);
    expect(fired?.ok).toBe(true);
    expect(fired?.fired?.lane).toBe("WEATHER_FRONT");
    expect(fired?.fired?.weather).toBe("METEORS");

    assertWeatherSync(await weather(page), "METEORS", "METEORS");
    await maybeShot(page, bootWorm, "s1-cyber-meteors.png");

    await clickTheme(page, "GARDEN");
    assertWeatherSync(await weather(page), "METEORS", "METEORS");

    await clickTheme(page, "VOLCANO");
    // worm#221: VOLCANO natively supports METEORS (crimson bolide).
    assertWeatherSync(await weather(page), "METEORS", "METEORS");

    await clickTheme(page, "CHRISTMAS");
    // CHRISTMAS excludes METEORS: renders its SNOW fallback while keeping the front alive.
    assertWeatherSync(await weather(page), "SNOW", "METEORS");

    await clickTheme(page, "CYBER");
    assertWeatherSync(await weather(page), "METEORS", "METEORS");
    await maybeShot(page, bootWorm, "s1-cyber-restored.png");
  });

  test("S2/S2b: independent per-ledger fronts survive hops and resolve cleanly after expiry", async ({ page, bootWorm }) => {
    await bootWorm("/");
    await enterSandbox(page, bootWorm, LEDGER_A);

    const fa = await forceFront(page);
    expect(fa?.fired?.weather).toBe("METEORS");

    await switchLedger(page, LEDGER_B);
    let w = await weather(page);
    expect(w.activeFront).toBeNull();
    expect(w.weather).not.toBe("METEORS");
    expect(w.pill).toBe(w.weather);
    expect(w.menuSelection).toBe(w.weather);

    const fb = await forceFront(page);
    const bWeather = fb?.fired?.weather;
    expect(fb?.fired?.lane).toBe("WEATHER_FRONT");
    expect(bWeather).toBe("FIREFLIES");
    assertWeatherSync(await weather(page), bWeather, bWeather);

    await switchLedger(page, LEDGER_A);
    assertWeatherSync(await weather(page), "METEORS", "METEORS");
    await maybeShot(page, bootWorm, "s2-ledger-a-restored.png");

    await switchLedger(page, LEDGER_B);
    assertWeatherSync(await weather(page), bWeather, bWeather);
    await maybeShot(page, bootWorm, "s2-ledger-b-restored.png");

    await page.evaluate((sp) => window.__directorSpeed(sp), EXPIRY_SPEED);
    await switchLedger(page, LEDGER_C);
    const fc = await forceFront(page);
    expect(fc?.fired?.lane).toBe("WEATHER_FRONT");
    const cBaseline = fc.fired.baseline;
    const cWeather = fc.fired.weather;
    expect((await weather(page)).weather).toBe(cWeather);

    await switchLedger(page, LEDGER_A);
    await page.waitForTimeout(EXPIRY_SLEEP_MS);
    await switchLedger(page, LEDGER_C);
    assertWeatherSync(await weather(page), cBaseline, null);
    await maybeShot(page, bootWorm, "s2b-ledger-c-expired.png");
  });

  test("S3: 2D fallback round-trip and unaffected no-front theme hops", async ({ page, bootWorm }) => {
    await bootWorm("/?renderer=2d");
    await enterSandbox(page, bootWorm, LEDGER_A);
    expect((await page.evaluate(() => window.__sandboxState())).mode).toBe("2d");

    const fired = await forceFront(page);
    expect(fired?.fired?.weather).toBe("METEORS");

    await clickTheme(page, "GARDEN");
    assertWeatherSync(await weather(page), "METEORS", "METEORS");

    await clickTheme(page, "CYBER");
    assertWeatherSync(await weather(page), "METEORS", "METEORS");
    await maybeShot(page, bootWorm, "s3-2d-cyber-restored.png");

    await page.evaluate(() => window.__directorReset());
    expect((await weather(page)).activeFront).toBeNull();

    await clickTheme(page, "GARDEN");
    assertWeatherSync(await weather(page), "RAIN", null);

    await clickTheme(page, "VOLCANO");
    assertWeatherSync(await weather(page), "EMBERFALL", null);
  });
});
