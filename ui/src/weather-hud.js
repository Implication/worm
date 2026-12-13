// worm#201: the single weather-HUD sync. Every writer of game.env.weather —
// the player's manual selection / theme changes (main.js syncWorldUI) and the
// autonomous lanes that morph weather outside applyWorld (World Director
// WEATHER_FRONT fronts and dream sweeps in game.js) — funnels through here so
// #pill-weather AND the weather-menu selection (wc-on) never drift from the
// active state. Per-theme gating is re-applied on every sync: a weather the
// active theme does not support stays disabled (issue #201 scope item 3).
import { isWeatherSupported } from "./data.js";

/**
 * Sync the weather HUD to the active weather: pill text, weather-menu
 * selection (wc-on), and per-theme gating of every weather button.
 * @param {string} weather active weather id
 * @param {string} theme active theme id (gating context)
 */
export function syncWeatherHud(weather, theme) {
  const pill = document.getElementById("pill-weather");
  if (pill) pill.textContent = weather;
  const row = document.querySelector('.wc-row[data-attr="weather"]');
  if (!row || typeof row.querySelectorAll !== "function") return;
  row.querySelectorAll(".wc-btn").forEach((/** @type {HTMLElement} */ b) => {
    const val = b.dataset.val;
    b.classList.toggle("wc-on", val === weather);
    const supported = isWeatherSupported(theme, val);
    /** @type {HTMLButtonElement} */ (b).disabled = !supported;
    b.classList.toggle("wc-disabled", !supported);
    b.style.opacity = supported ? "" : "0.32";
    b.style.cursor = supported ? "" : "not-allowed";
    b.title = supported ? "" : `${val} is not enabled for ${theme}`;
  });
}