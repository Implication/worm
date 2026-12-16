// Compact data-driven diorama builders for non-hero themes.
// Box tables live in ./blueprints/simple-themes.json and emit via voxel-blueprint.js.

import { emitDbBlueprint } from "./voxel-blueprint.js";
import simpleThemesData from "./blueprints/simple-themes.json" with { type: "json" };

/** @type {Record<string, { build: (ctx: { db: (...args: any[]) => void }) => void }>} */
export const SIMPLE_THEME_BUILDERS = Object.fromEntries(
  Object.entries(simpleThemesData.themes).map(([theme, boxes]) => [
    theme,
    { build: ({ db }) => emitDbBlueprint(db, boxes) },
  ]),
);
