// ThemeCartridge contract (worm#59): the seam between the renderer core and
// theme identity. `renderer.js` is engine only — it knows grid geometry, the
// worm, weather physics and the draw loop, and NOTHING about which theme is
// running. Every theme-specific look or behaviour flows through the active
// cartridge: its registry data (palette / atmosphere / sandbox skin / audio /
// fruits), its arena decor + TownContract, its per-chunk procedural generator
// and its rig (theme-owned worm attachments & ambient actors).
//
// One bot can own `themes/cyber.js`, another `themes/garden.js`, with zero
// file overlap in the renderer core: a theme is a registry entry in data.js
// plus a cartridge module here, registered in themes/index.js.
//
// ---------------------------------------------------------------------------
// ThemeCartridge
// ---------------------------------------------------------------------------
//   id             string   theme id, must match the THEME_REGISTRY key.
//   palette        object   { bg, grid, head, body, food, rock, border } hex
//                           colours — ground/worm/fruit/rock/border tints.
//   atmosphere     object   { fog, sun, sunI, amb, ambI, fill, fillI, motes }
//                           scene fog/light rig + ambient mote mode.
//   sandboxSkin    object   SANDBOX_SKINS entry (checkerDim, traceTile,
//                           solidDim, blockTint, glowProps, headLight,
//                           phase{...}) — streamed-world + phasing treatment.
//   audio          object?  registry audio profile (synth/scale/base/fx/death)
//   fruits         string[]? registry fruit shapes for this theme.
//   weatherHint    string?  registry default weather suggestion.
//   headStyle      string?  registry head treatment (e.g. "pumpkin").
//   chrome         object?  registry page-chrome palette (consumed by main.js).
//
//   buildArenaDecor(ctx) -> TownContract
//     Builds the theme's static arena decor into the renderer's decor pools
//     (ctx: { THREE, db, box, dummy, decorGroup, decorMats, tmpColor }) and
//     returns the contract the engine treats generically:
//       lights        [x, z][]  landmark light spots (pocket cones ride these)
//       structures    object?   live registry of shakeable/decorable structures
//       snowSurfaces  object?   surfaces that receive weather snow caps
//       actors        object    ambient-actor handles (populated by createRig)
//     Default: delegate to the shared decor builder registry (decor/index.js)
//     and return an empty contract.
//
//   generateChunk(seed, cx, cy, outChunk) -> void
//     Per-theme procedural pass over one streamed sandbox chunk BEFORE the
//     engine instances it. outChunk: { cx, cy, solid, variant, props,
//     propTint, propH, overlay, ovH, ovTint, ovFlags } (typed arrays,
//     CHUNK*CHUNK cells) — a theme may rewrite collision tags / prop kinds /
//     tints in place. Default: no-op (chunks stay terrain-generic).
//
//   createRig(THREE, ctx, contract) -> ThemeRig | null   (optional)
//     Stands up theme-owned worm attachments & ambient actors. ctx: { THREE,
//     box, dummy, scene, game, cx, cz, head, BODY_MAX, tmpColor, segPos,
//     burst, eerieHash }; contract is the TownContract from buildArenaDecor
//     (the rig may populate contract.actors). The rig's hooks are closures —
//     they must not depend on `this`:
//       update(dt, ts)                       per-frame actor animation
//       updateSpine(dt, ts, bodyCount, n, wormEerie)?
//                                            worm-attachment layer drawn right
//                                            after the body loop (spine, tail
//                                            sparks); rig zeroes its own count
//                                            when bodyCount <= 0
//       updateFloor(dt, ts)?                 arena floor field (decay /
//                                            deposit / ripples), arena only
//       tintGroundTile(i, x, y, color)?      per-tile theme tint; mutates the
//                                            shared THREE.Color in place
//       addRipple(gx, gy)?                   arena burst shockwave
//       onChew()?                            chew feedback (e.g. spine surge)
//       countTrail()? -> number              live trail-cell count (probe)
//       dispose()                            remove every scene object the rig
//                                            added + dispose its materials
//       debug() -> object                    probe payload snapshot
//
// ---------------------------------------------------------------------------
import { THEME_REGISTRY, sandboxSkin } from '../data.js';
import { buildThemeDecor } from '../decor/index.js';

/**
 * Fresh, empty TownContract: no landmark lights, no shared registries, no
 * ambient actors. The engine treats a missing registry as "theme has none".
 * @returns {{ lights: number[][], structures: unknown, snowSurfaces: unknown, actors: Record<string, unknown> }}
 */
export function emptyTownContract() {
  return { lights: [], structures: null, snowSurfaces: null, actors: {} };
}

/**
 * Validate + complete a cartridge spec. Data fields (palette, atmosphere,
 * chrome, fruits, audio, weatherHint, headStyle) come from THEME_REGISTRY[id]
 * unless given explicitly; an id with no registry entry and no explicit
 * palette/atmosphere is an error (the renderer's defensive CYBER fallback for
 * unknown themes lives in defaultCartridgeFor instead).
 * @param {object} spec
 * @returns {object} frozen ThemeCartridge
 */
export function defineThemeCartridge(spec) {
  if (!spec || typeof spec.id !== "string" || !spec.id) {
    throw new Error("ThemeCartridge: id is required (theme id string)");
  }
  const entry = THEME_REGISTRY[spec.id] || null;
  const palette = spec.palette || (entry && entry.palette);
  const atmosphere = spec.atmosphere || (entry && entry.atmosphere);
  if (!palette || !atmosphere) {
    throw new Error(
      `ThemeCartridge ${spec.id}: no THEME_REGISTRY entry and no explicit ` +
      "palette/atmosphere — add the theme to data.js or pass both");
  }
  const buildArenaDecor = typeof spec.buildArenaDecor === "function"
    ? spec.buildArenaDecor
    : function defaultBuildArenaDecor(ctx) {
        buildThemeDecor(spec.id, ctx);
        return emptyTownContract();
      };
  if (spec.createRig != null && typeof spec.createRig !== "function") {
    throw new Error(`ThemeCartridge ${spec.id}: createRig must be a function`);
  }
  const generateChunk = typeof spec.generateChunk === "function"
    ? spec.generateChunk
    : function defaultGenerateChunk() { /* chunks stay terrain-generic */ };
  return Object.freeze({
    id: spec.id,
    palette,
    atmosphere,
    sandboxSkin: spec.sandboxSkin || sandboxSkin(spec.id),
    audio: spec.audio || (entry && entry.audio) || null,
    fruits: spec.fruits || (entry && entry.fruits) || null,
    weatherHint: spec.weatherHint || (entry && entry.weatherHint) || null,
    headStyle: spec.headStyle || (entry && entry.headStyle) || null,
    chrome: spec.chrome || (entry && entry.chrome) || null,
    buildArenaDecor,
    generateChunk,
    createRig: spec.createRig || null,
  });
}

/**
 * Cartridge for any theme id, registered or not. Unregistered ids fall back
 * to CYBER registry data (the renderer's historic `|| THEME_PALETTES.CYBER`
 * defensive path) while keeping the requested id, so a typo'd theme still
 * renders instead of crashing the draw loop.
 * @param {string} themeId
 * @returns {object} ThemeCartridge
 */
export function defaultCartridgeFor(themeId) {
  if (THEME_REGISTRY[themeId]) return defineThemeCartridge({ id: themeId });
  const cyber = THEME_REGISTRY.CYBER;
  return defineThemeCartridge({
    id: themeId,
    palette: cyber.palette,
    atmosphere: cyber.atmosphere,
    chrome: cyber.chrome,
    fruits: cyber.fruits,
    audio: cyber.audio,
    weatherHint: cyber.weatherHint,
    headStyle: cyber.headStyle,
  });
}