// worm#253 (M4) — the hearth voice and winter-night bed must actually build,
// track the weather, obey the mixer, and dispose cleanly across theme hops.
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

/** Trusted gesture so Tone.js can start its AudioContext. */
async function unlockAudio(page) {
  await page.mouse.click(640, 400);
  await page.waitForTimeout(900);
}

test("CHRISTMAS builds the hearth bed and it tracks CLEAR / SNOW / SNOWSTORM", async ({ bootWorm, page }) => {
  await bootWorm("/");
  await pick(page, "theme", "CHRISTMAS");
  await unlockAudio(page);

  const base = await page.evaluate(() => window.__audioAmbient());
  expect(base.theme, "rig should be the CHRISTMAS theme").toBe("CHRISTMAS");
  expect(base.bed, "CHRISTMAS must have an ambient bed").toBe(true);
  expect(base.nodes, "bed (3) + voice rolloff (1) over the 6 base nodes").toBe(10);

  for (const weather of ["CLEAR", "SNOW", "SNOWSTORM"]) {
    await pick(page, "weather", weather);
    const a = await page.evaluate(() => window.__audioAmbient());
    const want = HEARTH.weather[weather];
    expect(a.weather, `weather did not apply ${weather}`).toBe(weather);
    expect(a.cutoff, `${weather} cutoff`).toBeCloseTo(want.cutoff, 1);
    // Gain ramps, so assert it moved toward the target rather than snapping.
    expect(a.gain, `${weather} gain`).toBeGreaterThan(0);
    expect(a.gain, `${weather} gain overshoot`).toBeLessThanOrEqual(want.gain * 1.05);
    expect(a.noiseState, `${weather} noise must be running`).toBe("started");
  }
});

test("the hearth bed silences on mute and scales with the master trim", async ({ bootWorm, page }) => {
  await bootWorm("/");
  await pick(page, "theme", "CHRISTMAS");
  await pick(page, "weather", "SNOWSTORM");
  await unlockAudio(page);

  await page.evaluate(() => window.__setAudioMix({ master: 0 }));
  await page.waitForTimeout(700);
  let a = await page.evaluate(() => window.__audioAmbient());
  expect(a.gain, "master at zero must silence the bed").toBe(0);

  await page.evaluate(() => window.__setAudioMix({ master: 0.5 }));
  await page.waitForTimeout(700);
  a = await page.evaluate(() => window.__audioAmbient());
  expect(a.gain).toBeCloseTo(HEARTH.weather.SNOWSTORM.gain * 0.5, 4);
});

test("rapid theme switching disposes every node — no leak, no orphaned noise", async ({ bootWorm, page }) => {
  await bootWorm("/");
  await unlockAudio(page);

  const seq = ["CHRISTMAS", "CYBER", "GARDEN", "CHRISTMAS", "ARCTIC", "CHRISTMAS"];
  const seen = [];
  for (const theme of seq) {
    await pick(page, "theme", theme);
    const a = await page.evaluate(() => window.__audioAmbient());
    seen.push({ theme: a.theme, nodes: a.nodes, bed: a.bed, noise: a.noiseState });
  }

  // Same theme must report the same node count every time it comes back.
  const firsts = seen.filter((s) => s.theme === "CHRISTMAS");
  expect(firsts.length).toBe(3);
  const n0 = firsts[0].nodes;
  for (const s of firsts) {
    expect(s.nodes, `CHRISTMAS node count drifted across switches: ${JSON.stringify(seen)}`).toBe(n0);
  }
  expect(n0, "CHRISTMAS = 6 base + 3 bed + 1 voice rolloff").toBe(10);

  // A theme with no bed must report none, proving the old bed was torn down.
  const cyber = seen.find((s) => s.theme === "CYBER");
  expect(cyber.bed, "CYBER has no ambient bed").toBe(false);
  expect(cyber.nodes, "CYBER = 6 base nodes only").toBe(6);
});
