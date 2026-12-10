// Cartridge registry (worm#59): themeId -> ThemeCartridge. The renderer core
// resolves the active theme through cartridgeFor() and nothing else — adding
// or retuning a theme is a change here plus in themes/<id>.js (and the
// THEME_REGISTRY data entry), never in renderer.js.
import { defineThemeCartridge, defaultCartridgeFor, emptyTownContract } from './contract.js';
import cyber from './cyber.js';
import garden from './garden.js';

const REGISTRY = new Map();
const DEFAULTS = new Map();

/**
 * Register a cartridge, superseding any cached default for its id. Cartridges
 * are frozen and stateless (rig state lives per activation), so this is safe
 * to call at module load or from a test harness.
 * @param {object} cart ThemeCartridge (from defineThemeCartridge)
 */
export function registerCartridge(cart) {
  if (!cart || typeof cart.id !== "string" || typeof cart.buildArenaDecor !== "function") {
    throw new Error("registerCartridge: expected a ThemeCartridge with id + buildArenaDecor");
  }
  REGISTRY.set(cart.id, cart);
  DEFAULTS.delete(cart.id);
}

registerCartridge(cyber);
registerCartridge(garden);

/**
 * The cartridge for a theme id: the registered one when present, otherwise a
 * memoized default (registry data, or the defensive CYBER fallback for ids
 * that were never registered).
 * @param {string} themeId
 * @returns {object} ThemeCartridge
 */
export function cartridgeFor(themeId) {
  const cart = REGISTRY.get(themeId);
  if (cart) return cart;
  let def = DEFAULTS.get(themeId);
  if (!def) {
    def = defaultCartridgeFor(themeId);
    DEFAULTS.set(themeId, def);
  }
  return def;
}

export { defineThemeCartridge, emptyTownContract };