// Theme decor registry: themeId -> builder(ctx).
import * as cyber from './cyber.js';
import * as garden from './garden.js';
import * as volcano from './volcano.js';
import * as christmas from './christmas.js';
import * as arctic from './arctic.js';
import { build as buildDusk } from './dusk.js';
import { SIMPLE_THEME_BUILDERS } from './simple-themes.js';
import * as volcanoSeasons from '../volcano-seasons.js';

const BUILDERS = {
  CYBER: cyber,
  GARDEN: garden,
  VOLCANO: volcano,
  CHRISTMAS: christmas,
  ARCTIC: arctic,
  DUSK: { build: buildDusk },
  ...SIMPLE_THEME_BUILDERS,
};

// Introspectable registry (worm#151): the theme-cartridge validator checks
// builder shape and ownership against this map. Same object, no behavior change.
export const THEME_DECOR_BUILDERS = BUILDERS;

export function buildThemeDecor(themeId, ctx) {
  ctx.volcanoSeasons = ctx.volcanoSeasons || volcanoSeasons;
  const b = BUILDERS[themeId];
  if (b) b.build(ctx);
}
