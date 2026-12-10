// GARDEN starter cartridge (worm#59 acceptance criterion): a theme can be
// registered without touching renderer.js. Today it is registry data (data.js)
// plus the shared decor builder (decor/garden.js flowers) behind the default
// contract — no rig and no chunk overrides yet. The GARDEN roadmap bot fleshes
// this module out on its own (trees/water generateChunk, pollen actors,
// createRig) with zero renderer-core overlap.
import { defineThemeCartridge } from './contract.js';

export default defineThemeCartridge({ id: "GARDEN" });