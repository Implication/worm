// NIGHT time-of-day for CHRISTMAS: the button is theme-gated, the night
// look lands (pill + vignette + hearth bed still-hours), and the colourful
// fairy batch renders in the scene.
import { test, expect } from "./fixtures/worm.mjs";
import { AMBIENT_BEDS } from "../src/audio-ambient.js";

const HEARTH = AMBIENT_BEDS.CHRISTMAS;

/** Click a weather/theme control by value from the menu row. */
async function pick(page, attr, value) {
  const ok = await page.evaluate(([a, v]) => {
    const btn = document.querySelector(`.wc-row[data-attr="${a}"] .wc-btn[data-val="${v}"]`);
    if (!btn) return false;
    btn.click();
    return true;
  }, [attr, value]);
  expect(ok, `no ${attr} control for ${value}`).toBe(true);
  await page.waitForTimeout(450);
}

test("CHRISTMAS renders the fairy batch and NIGHT lands the night look", async ({ bootWorm, page }) => {
  await bootWorm("/");
  await pick(page, "theme", "CHRISTMAS");

  const batches = await page.evaluate(() => window.__decorBatches());
  const fairy = batches.find((b) => b.name === "xmas-fairy");
  expect(fairy, "xmas-fairy batch must render for CHRISTMAS").toBeTruthy();
  expect(fairy.count, "a real string of lights, not a token strand").toBeGreaterThanOrEqual(100);

  await pick(page, "weather", "CLEAR");
  expect(await page.textContent("#pill-weather")).toBe("CLEAR");
  await page.waitForTimeout(900);
  await page.screenshot({ path: "visual-out/xmas-day-clear.png" });

  await pick(page, "weather", "NIGHT");
  expect(await page.textContent("#pill-weather")).toBe("NIGHT");
  const vig = await page.evaluate(() => document.getElementById("weather-vignette").style.opacity);
  expect(parseFloat(vig)).toBeCloseTo(0.28, 2);
  await page.waitForTimeout(900);
  await page.screenshot({ path: "visual-out/xmas-night.png" });

  // The street breathes: twinkle must be live under NIGHT.
  const tw = await page.evaluate(() => window.__fairyTwinkle());
  expect(tw, "twinkle probe must exist for CHRISTMAS").toBeTruthy();
  expect(tw.bulbs, "twinkling bulbs").toBeGreaterThanOrEqual(60);
  expect(tw.icicles, "dripping icicles").toBeGreaterThanOrEqual(20);
  await page.waitForTimeout(500);
  const tw2 = await page.evaluate(() => window.__fairyTwinkle());
  expect(tw2.sampleDelta, "fairy lights must animate frame-to-frame").toBeGreaterThan(0.001);
  await page.screenshot({ path: "visual-out/xmas-night-twinkle.png" });
});

test("NIGHT drives the hearth bed to its still-hours shaping", async ({ bootWorm, page }) => {
  await bootWorm("/");
  await pick(page, "theme", "CHRISTMAS");
  await page.mouse.click(640, 400); // unlock Tone.js
  await page.waitForTimeout(900);

  await pick(page, "weather", "NIGHT");
  const a = await page.evaluate(() => window.__audioAmbient());
  expect(a.weather).toBe("NIGHT");
  expect(a.cutoff, "NIGHT cutoff").toBeCloseTo(HEARTH.weather.NIGHT.cutoff, 1);
  expect(a.gain, "NIGHT gain").toBeGreaterThan(0);
  expect(a.gain, "NIGHT gain overshoot").toBeLessThanOrEqual(HEARTH.weather.NIGHT.gain * 1.05);
});

test("NIGHT gating follows the registry: rostered themes must opt in", async ({ bootWorm, page }) => {
  await bootWorm("/");
  const nightBtn = () => page.evaluate(() => {
    const btn = document.querySelector('.wc-row[data-attr="weather"] .wc-btn[data-val="NIGHT"]');
    return btn ? { disabled: btn.disabled } : null;
  });

  // GARDEN has an explicit weather roster that does not include NIGHT.
  await pick(page, "theme", "GARDEN");
  const garden = await nightBtn();
  expect(garden, "NIGHT button should exist (registry-driven)").toBeTruthy();
  expect(garden.disabled, "NIGHT must be disabled for rostered themes that skip it").toBe(true);

  // CHRISTMAS opted in.
  await pick(page, "theme", "CHRISTMAS");
  const xmas = await nightBtn();
  expect(xmas.disabled, "CHRISTMAS supports NIGHT").toBe(false);

  // CYBER has no roster: default-open semantics, every weather is fair game.
  await pick(page, "theme", "CYBER");
  const cyber = await nightBtn();
  expect(cyber.disabled, "roster-less themes stay default-open").toBe(false);
});
