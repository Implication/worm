// Theme decor registry: themeId -> builder(ctx).
import * as cyber from './cyber.js';
import * as garden from './garden.js';
import * as volcano from './volcano.js';
import * as christmas from './christmas.js';
import { SIMPLE_THEME_BUILDERS } from './simple-themes.js';
import * as volcanoSeasons from '../volcano-seasons.js';

const BUILDERS = {
  CYBER: cyber,
  GARDEN: garden,
  VOLCANO: volcano,
  CHRISTMAS: christmas,
  ...SIMPLE_THEME_BUILDERS,
};

export function buildThemeDecor(themeId, ctx) {
  ctx.volcanoSeasons = ctx.volcanoSeasons || volcanoSeasons;
  const b = BUILDERS[themeId];
  if (b) b.build(ctx);
}
