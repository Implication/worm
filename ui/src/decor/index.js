// Theme decor registry: themeId -> builder(ctx). ctx carries the renderer
// internals (db, THREE, box, dummy, decorGroup, decorMats, tmpColor); theme
// modules own their own layout constants.
import * as cyber from './cyber.js';
import * as matrix from './matrix.js';
import * as garden from './garden.js';
import * as volcano from './volcano.js';
import * as desert from './desert.js';
import * as arctic from './arctic.js';
import * as dusk from './dusk.js';
import * as christmas from './christmas.js';
import * as halloween from './halloween.js';
import * as thanksgiving from './thanksgiving.js';
import * as lunar from './lunar.js';
import * as diwali from './diwali.js';
import * as newyear from './newyear.js';
import * as valentine from './valentine.js';
import * as stpatrick from './stpatrick.js';
import * as easter from './easter.js';
import * as july4 from './july4.js';
import * as volcanoSeasons from '../volcano-seasons.js';

const BUILDERS = { CYBER: cyber, MATRIX: matrix, GARDEN: garden, VOLCANO: volcano, DESERT: desert, ARCTIC: arctic, DUSK: dusk, CHRISTMAS: christmas, HALLOWEEN: halloween, THANKSGIVING: thanksgiving, LUNAR: lunar, DIWALI: diwali, NEWYEAR: newyear, VALENTINE: valentine, STPATRICK: stpatrick, EASTER: easter, JULY4: july4 };

export function buildThemeDecor(themeId, ctx) {
  // worm#185: the VOLCANO decor reads its seasonal still registry from ctx —
  // decor modules stay import-free (source-hygiene tested), so shared data is
  // injected here exactly like ctx.volcanoAnchors. Idempotent: an explicit
  // ctx.volcanoSeasons (tests) always wins.
  ctx.volcanoSeasons = ctx.volcanoSeasons || volcanoSeasons;
  const b = BUILDERS[themeId];
  if (b) b.build(ctx);
}
