// World foundation data: vocab, theme registry, fruit shapes, weather, cues.
// Pure tables — no DOM, no three.js. Adding a theme = one entry here plus
// (optionally) a decor builder and a rig module.

const SPEEDS = ["SLOW", "NORMAL", "TURBO"];
// The embedded wasm director is a legacy 4-theme mirror (old logit contract);
// the playable vocabulary is everything in THEME_REGISTRY, and typed prompts
// resolve the full catalog through WORLD_CUES on top of the wasm's guess.
const THEMES = ["CYBER", "MATRIX", "GARDEN", "VOLCANO"];
const WALLS = ["SOLID", "WRAP"];
const OBSTACLES = ["CLEAR", "MAZE"];
const FOODS = ["SINGLE", "FEAST", "FRENZY"];
// ---------------------------------------------------------------------------
// World foundation registries. Adding a theme / fruit / weather = adding one
// entry here; the renderer, page chrome, world controls and cue system all
// read from these tables.
//   palette    — voxel world colors (grid/head/body/food/rock/border/bg)
//   atmosphere — fog + light rig + ambient mote style
//   chrome     — page-wide CSS vars written to :root by applyChrome()
//   fruits     — FRUIT_SHAPES pool spawned while this theme is active
//   audio      — synth voice + fx character for the theme's sound rig
//   weatherHint— weather applied on theme switch unless the user set one
// ---------------------------------------------------------------------------
const THEME_REGISTRY = {
  CYBER: {
    palette: { bg: "#090d1a", grid: "#161e38", head: "#22d3ee", body: "#6366f1", food: "#f43f5e", rock: "#475569", border: "#ec4899" },
    atmosphere: { fog: 0.016, sun: "#9be7ff", sunI: 1.15, amb: "#26314f", ambI: 0.62, fill: "#ec4899", fillI: 0.30, motes: "drift" },
    chrome: { bg: "#090d1a", panel: "rgba(13,20,40,0.72)", inset: "rgba(4,8,18,0.55)", border: "rgba(148,163,184,0.18)", text: "#dbe4f5", dim: "#8296b8", strong: "#ffffff", accent: "#22d3ee", accent2: "#ec4899", onAccent: "#06121f", overlay: "rgba(4,8,18,0.74)" },
    fruits: ["datacore", "gem"],
    // worm#274: CYBER's baseline weather is AURORA — a CYBER-native,
    // atmosphere-only spectacle (works-weather.js marks it `server: null`, so
    // it is never a server front). The old RAIN baseline made the board read
    // "almost always raining" and buried every non-rain front effect under
    // constant rain; AURORA (rain: 0, auroraLight) clears the default lane so
    // fronts land visibly when they do. GARDEN keeps RAIN on purpose (the
    // rainy-garden solitude feel target, below).
    weatherHint: "AURORA",
    audio: { synth: "fat", scale: [0, 2, 4, 7, 9], base: "C3", fx: { rev: 0.16, del: 0.1 }, death: "sub" },
  },
  MATRIX: {
    palette: { bg: "#040d07", grid: "#0b2413", head: "#4ade80", body: "#16a34a", food: "#bef264", rock: "#1e3a29", border: "#22c55e" },
    atmosphere: { fog: 0.030, sun: "#4ade80", sunI: 0.95, amb: "#0c2a16", ambI: 0.70, fill: "#16a34a", fillI: 0.22, motes: "rain" },
    chrome: { bg: "#040d07", panel: "rgba(8,28,16,0.72)", inset: "rgba(2,8,4,0.55)", border: "rgba(74,222,128,0.16)", text: "#d3f2dd", dim: "#6fae86", strong: "#f0fff4", accent: "#4ade80", accent2: "#bef264", onAccent: "#04140a", overlay: "rgba(2,8,4,0.74)" },
    fruits: ["berry", "gem"],
    audio: { synth: "square", scale: [0, 3, 5, 7, 10], base: "C4", fx: { rev: 0.12, del: 0.3 }, death: "glitch" },
  },
  GARDEN: {
    // worm#55 Zen garden identity: Minecraft/voxel-native Kyoto garden with
    // legible misty daylight, moss-and-stone base, vermillion torii, sakura
    // blush, warm stone-lantern amber, and a smooth rounded koi-spirit worm.
    wormStyle: "smooth",
    buildingCutaway: false,
    palette: { bg: "#16221e", grid: "#364f3b", head: "#f6eee0", body: "#56a082", food: "#f97316", rock: "#7a867e", border: "#d94336" },
    atmosphere: { fog: 0.015, sun: "#eef5ea", sunI: 1.24, amb: "#31463b", ambI: 0.80, fill: "#f5b041", fillI: 0.34, motes: "petals" },
    chrome: { bg: "#121c18", panel: "rgba(20,33,26,0.78)", inset: "rgba(9,16,12,0.55)", border: "rgba(138,160,142,0.24)", text: "#dde9df", dim: "#8ea693", strong: "#f6fbf7", accent: "#d94336", accent2: "#f9a8d4", onAccent: "#fff7f2", overlay: "rgba(11,18,14,0.78)" },
    fruits: ["berry", "apple"],
    audio: { synth: "lofiKoto", scale: [0, 2, 5, 7, 9], base: "D4", fx: { rev: 0.52, del: 0.18 }, death: "pluckDown" },
    // Feel target: rainy garden solitude — the garden looks best in the rain,
    // with drifting sakura petals riding along.
    weatherHint: "RAIN",
    // Feature-flagged weather roster: gates off cyber/apocalyptic weathers
    // (EERIE, AURORA, EMBERFALL, LAVARAIN, ASHFALL, HURRICANE) that bleed
    // cyberpunk cyan/magenta or don't belong in a contemplative garden.
    // worm#220: METEORS joins the roster as a theme-native jade meteor event —
    // its green/emerald styling rides weatherOverrides + meteorStyle() below,
    // never CYBER's neon or VOLCANO's molten red.
    weatherSupport: ["RAIN", "PETALS", "CLEAR", "FOG", "WETFOG", "STORM", "SNOW", "SNOWSTORM", "FIREFLIES", "METEORS"],
    // Theme-scoped weather lighting/fog overrides so shared weathers keep
    // authentic Japanese-garden color harmony instead of CYBER neon tints.
    weatherOverrides: {
      RAIN:      { fogColor: "#14201c", colorBlend: 0.35, lightTint: "#c8dcd4", lightBlend: 0.25, fillTint: "#f5a623", fillBlend: 0.35, sheenKey: "wet" },
      STORM:     { fogColor: "#0e1718", colorBlend: 0.55, lightTint: "#9fb5c2", lightBlend: 0.45, fillTint: "#f59e0b", fillBlend: 0.30, lightMul: 0.72, sheenKey: "wet" },
      FOG:       { fogColor: "#1e2c26", colorBlend: 0.65, lightTint: "#cbd9d0", lightBlend: 0.40, fillTint: "#f5b041", fillBlend: 0.25, lightMul: 0.68, decorFog: true },
      WETFOG:    { fogColor: "#1a2824", colorBlend: 0.58, lightTint: "#bfd2cb", lightBlend: 0.38, fillTint: "#f5b041", fillBlend: 0.30, lightMul: 0.74, decorFog: true },
      SNOW:      { fogColor: "#1a2530", colorBlend: 0.48, lightTint: "#e8f2fc", lightBlend: 0.52, fillTint: "#f5b041", fillBlend: 0.22, lightMul: 1.15 },
      SNOWSTORM: { fogColor: "#1d2936", colorBlend: 0.62, lightTint: "#eef6ff", lightBlend: 0.68, fillTint: "#dbeafe", fillBlend: 0.45, lightMul: 1.12 },
      // worm#220 theme-native jade meteor night: deep moss-green murk with an
      // emerald key light and jade fill — the meteor reads as a green celestial
      // event inside the garden, not CYBER neon or VOLCANO molten.
      METEORS:   { fogColor: "#0f1e17", colorBlend: 0.5, lightTint: "#bdf5d8", lightBlend: 0.44, fillTint: "#34d399", fillBlend: 0.52, lightMul: 0.8, rainColor: "#6ee7b7", sheenKey: "gardenMeteor" },
      PETALS:    { fogColor: "#241d22", colorBlend: 0.24, lightTint: "#fff0f4", lightBlend: 0.32, fillTint: "#f9a8d4", fillBlend: 0.35, lightMul: 1.08, capColor: "#fbcfe8", capEmissive: "#f9a8d4", capEmissiveI: 0.14, sheenKey: "gardenPetals" },
      FIREFLIES: { fogColor: "#0f1a16", colorBlend: 0.55, lightTint: "#8fb89e", lightBlend: 0.32, fillTint: "#fbbf24", fillBlend: 0.58, lightMul: 0.62, rainColor: "#fde68a", sheenKey: "gardenFireflies" },
      CLEAR:     { fogColor: "#1b2922", colorBlend: 0.18, lightTint: "#fff2d6", lightBlend: 0.22, fillTint: "#f5b041", fillBlend: 0.35, lightMul: 1.08 },
    },
  },
  VOLCANO: {
    buildingCutaway: true,
    palette: { bg: "#191a2a", grid: "#35303a", head: "#e69960", body: "#514554", food: "#fde68a", rock: "#74534b", border: "#dd784b" },
    atmosphere: { fog: 0.015, sun: "#ffdfc4", sunI: 1.32, amb: "#586b83", ambI: 0.96, fill: "#f69b61", fillI: 0.56, motes: "embers" },
    chrome: { bg: "#141218", panel: "rgba(34,31,38,0.86)", inset: "rgba(12,15,23,0.65)", border: "rgba(245,173,112,0.3)", text: "#f2e7db", dim: "#c4b4af", strong: "#fff6e2", accent: "#fbbf59", accent2: "#f28d72", onAccent: "#211923", overlay: "rgba(20,18,24,0.8)" },
    fruits: ["amberFig", "sunstone"],
    audio: { synth: "tideDrum", scale: [0, 3, 5, 7, 10], base: "A2", fx: { rev: 0.32, del: 0.08 }, death: "pluckDown" },
    weatherHint: "EMBERFALL",
    // worm#221: METEORS joins the volcanic roster as the theme-native
    // crimson/molten bolide variant (see the METEORS override below —
    // red cores + ember trails, NOT CYBER's neon cyber-meteor styling).
    weatherSupport: ["CLEAR", "EMBERFALL", "ASHFALL", "LAVARAIN", "METEORS", "FOG", "RAIN", "STORM", "EERIE"],
    weatherOverrides: {
      CLEAR: { wind: 0.38, fogColor: "#302539", colorBlend: 0.22 },
      // `strikes: true` (worm#221): this weather's projectiles physically
      // strike structures through the L1 debris lane (see rigs/voxel-debris.js
      // weatherStrike). Declared per-theme so the strike seam stays isolated:
      // the same weather id in another theme never damages through it.
      EMBERFALL: { fogColor: "#442936", colorBlend: 0.52, fillTint: "#fbbf59", lightTint: "#f8cfaa", rainColor: "#fbbf59", lightMul: 1.04, wind: 1.5, strikes: true },
      // VOLCANO meteor: crimson/molten re-entry over the harbor — red fog
      // wash, molten-red streaks, deep-crimson fill light. Distinct from
      // CYBER's cyan/magenta cyber-meteor and the generic amber default.
      METEORS: { fogColor: "#3a1410", colorBlend: 0.58, lightTint: "#ff8a6a", lightBlend: 0.45, fillTint: "#dc2626", fillBlend: 0.55, lightMul: 0.86, rainColor: "#ff3b1f" },
      ASHFALL: { fogColor: "#514859", colorBlend: 0.65, rainColor: "#b9b2c8", wind: 0.85, decorFog: true },
      LAVARAIN: { fogColor: "#542a2c", colorBlend: 0.6, rainColor: "#f5a34e", fillTint: "#f59e0b", fillBlend: 0.75, wind: 1.2, strikes: true },
      FOG: { fogColor: "#495254", colorBlend: 0.68, lightTint: "#ede5be", lightBlend: 0.38, decorFog: true },
      RAIN: { fogColor: "#173043", colorBlend: 0.5, wind: 1.2, sheenKey: "wet" },
      STORM: { fogColor: "#22233d", colorBlend: 0.62, wind: 3.6, sheenKey: "wet", lightMul: 0.8 },
      EERIE: { brokenCity: false, fogColor: "#263234", fogMul: 2.25, fillTint: "#f6a969", lightTint: "#aaccca", lightMul: 0.62, vignette: 0.37 },
    },
  },
  ARCTIC: {
    palette: { bg: "#eaf4fb", grid: "#d3e6f5", head: "#0ea5e9", body: "#38bdf8", food: "#f472b6", rock: "#94a3b8", border: "#7dd3fc" },
    atmosphere: { fog: 0.011, sun: "#f0f9ff", sunI: 1.30, amb: "#c4d9e8", ambI: 0.85, fill: "#38bdf8", fillI: 0.22, motes: "snow" },
    chrome: { bg: "#eaf4fb", panel: "rgba(255,255,255,0.78)", inset: "rgba(14,116,180,0.07)", border: "rgba(14,165,233,0.20)", text: "#35566b", dim: "#7ea0b5", strong: "#0b2231", accent: "#0ea5e9", accent2: "#f472b6", onAccent: "#f0fbff", overlay: "rgba(234,244,251,0.78)" },
    fruits: ["gem", "berry"],
    audio: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "C5", fx: { rev: 0.5, del: 0.15 }, death: "bellDown" },
    weatherHint: "SNOW",
  },
  DESERT: {
    palette: { bg: "#f2e3c2", grid: "#e3cfa3", head: "#0d9488", body: "#0f766e", food: "#ef4444", rock: "#92400e", border: "#b45309" },
    atmosphere: { fog: 0.010, sun: "#fff7e0", sunI: 1.32, amb: "#e6d3a8", ambI: 0.82, fill: "#fb923c", fillI: 0.24, motes: "drift" },
    chrome: { bg: "#f2e3c2", panel: "rgba(255,248,230,0.76)", inset: "rgba(146,64,14,0.07)", border: "rgba(180,83,9,0.18)", text: "#4a3826", dim: "#8a7458", strong: "#2b1d0e", accent: "#b45309", accent2: "#0d9488", onAccent: "#fff7ed", overlay: "rgba(242,227,194,0.78)" },
    fruits: ["gem", "cherry"],
    audio: { synth: "warm", scale: [0, 2, 4, 7, 9], base: "D3", fx: { rev: 0.35, del: 0.2 }, death: "warmDown" },
  },
  DUSK: {
    palette: { bg: "#1a0b26", grid: "#2c1440", head: "#f0abfc", body: "#a855f7", food: "#fbbf24", rock: "#5b3a73", border: "#e879f9" },
    atmosphere: { fog: 0.019, sun: "#fda4af", sunI: 1.00, amb: "#43205c", ambI: 0.62, fill: "#7c3aed", fillI: 0.35, motes: "drift" },
    chrome: { bg: "#1a0b26", panel: "rgba(42,18,60,0.72)", inset: "rgba(12,4,20,0.55)", border: "rgba(232,121,249,0.18)", text: "#ecd9f7", dim: "#a97fc6", strong: "#fdf4ff", accent: "#e879f9", accent2: "#fb923c", onAccent: "#1d0729", overlay: "rgba(12,4,20,0.74)" },
    fruits: ["star", "cherry"],
    audio: { synth: "warm", scale: [0, 2, 4, 7, 9], base: "C3", fx: { rev: 0.35, del: 0.25 }, death: "warmDown" },
  },
  CHRISTMAS: {
    palette: { bg: "#0d1511", grid: "#20372a", head: "#f8fafc", body: "#dc2626", food: "#fbbf24", rock: "#3d4a52", border: "#22c55e" },
    atmosphere: { fog: 0.014, sun: "#ffeed2", sunI: 1.10, amb: "#1d2f24", ambI: 0.68, fill: "#22c55e", fillI: 0.25, motes: "snow" },
    chrome: { bg: "#0d1511", panel: "rgba(17,27,22,0.72)", inset: "rgba(7,13,10,0.55)", border: "rgba(34,197,94,0.18)", text: "#dcebe2", dim: "#7fa38c", strong: "#f6fffa", accent: "#22c55e", accent2: "#fbbf24", onAccent: "#04140a", overlay: "rgba(7,13,10,0.74)" },
    fruits: ["gift", "candyCane", "star"],
    audio: { synth: "musicbox", scale: [0, 2, 4, 7, 9], base: "C5", fx: { rev: 0.45, del: 0.1 }, death: "bellDown" },
    weatherHint: "SNOW",
    // issue #250: the village is a winter night, so the roster is the cold
    // weathers plus AURORA over the ridge. Cyber/apocalyptic events (EERIE,
    // EMBERFALL, LAVARAIN, ASHFALL, HURRICANE, METEORS) stay gated off —
    // none of them belong over a Christmas market.
    weatherSupport: ["SNOW", "SNOWSTORM", "CLEAR", "FOG", "WETFOG", "AURORA"],
    // Theme-scoped overrides so the shared cold weathers keep the village's
    // deep-evergreen-and-hearth-amber harmony instead of a generic winter look:
    // the fill light stays mulled-wine/amber (the market's own glow) while the
    // key goes snow-bright.
    weatherOverrides: {
      SNOW:      { fogColor: "#16222c", colorBlend: 0.45, lightTint: "#f2f7ff", lightBlend: 0.55, fillTint: "#fbbf24", fillBlend: 0.28, lightMul: 1.18 },
      SNOWSTORM: { fogColor: "#1b2836", colorBlend: 0.62, lightTint: "#f6faff", lightBlend: 0.70, fillTint: "#dbeafe", fillBlend: 0.45, lightMul: 1.10 },
      CLEAR:     { fogColor: "#0d1813", colorBlend: 0.16, lightTint: "#ffeed2", lightBlend: 0.24, fillTint: "#fbbf24", fillBlend: 0.40, lightMul: 1.12 },
      FOG:       { fogColor: "#1c2724", colorBlend: 0.62, lightTint: "#dbe7e2", lightBlend: 0.40, fillTint: "#fbbf24", fillBlend: 0.34, lightMul: 0.70, decorFog: true },
      WETFOG:    { fogColor: "#182428", colorBlend: 0.58, lightTint: "#cfe0e4", lightBlend: 0.38, fillTint: "#f59e0b", fillBlend: 0.32, lightMul: 0.76, decorFog: true, sheenKey: "wet" },
      AURORA:    { fogColor: "#0b1a1c", colorBlend: 0.50, lightTint: "#b9f5e0", lightBlend: 0.42, fillTint: "#34d399", fillBlend: 0.50, lightMul: 0.85, rainColor: "#a7f3d0" },
    },
  },
  HALLOWEEN: { headStyle: "pumpkin",
    palette: { bg: "#130a16", grid: "#2c1733", head: "#fb923c", body: "#7c3aed", food: "#f97316", rock: "#413449", border: "#a855f7" },
    atmosphere: { fog: 0.026, sun: "#e3c7ff", sunI: 0.85, amb: "#241531", ambI: 0.58, fill: "#a855f7", fillI: 0.30, motes: "drift", glow: true },
    chrome: { bg: "#130a16", panel: "rgba(24,13,28,0.72)", inset: "rgba(10,5,12,0.55)", border: "rgba(168,85,247,0.18)", text: "#ead9f2", dim: "#a37fc0", strong: "#fdf4ff", accent: "#fb923c", accent2: "#a855f7", onAccent: "#1c0a02", overlay: "rgba(10,5,12,0.74)" },
    fruits: ["pumpkin", "gem", "star"],
    audio: { synth: "eerie", scale: [0, 3, 5, 7, 10], base: "A3", fx: { rev: 0.55, del: 0.3 }, death: "warmDown" },
    weatherHint: "EERIE",
  },
  THANKSGIVING: {
    palette: { bg: "#180f07", grid: "#35240f", head: "#fbbf24", body: "#b45309", food: "#f59e0b", rock: "#4a3b2a", border: "#d97706" },
    atmosphere: { fog: 0.015, sun: "#ffd9a0", sunI: 1.05, amb: "#2c2013", ambI: 0.64, fill: "#d97706", fillI: 0.26, motes: "embers" },
    chrome: { bg: "#180f07", panel: "rgba(29,19,10,0.72)", inset: "rgba(12,8,4,0.55)", border: "rgba(217,119,6,0.18)", text: "#f0e2d0", dim: "#b39270", strong: "#fff8ed", accent: "#fbbf24", accent2: "#d97706", onAccent: "#1c1205", overlay: "rgba(12,8,4,0.74)" },
    fruits: ["berry", "star"],
    audio: { synth: "warm", scale: [0, 2, 4, 7, 9], base: "C3", fx: { rev: 0.25, del: 0.1 }, death: "warmDown" },
    weatherHint: "PETALS",
  },
  LUNAR: {
    palette: { bg: "#1c0909", grid: "#3d1616", head: "#fcd34d", body: "#dc2626", food: "#fde68a", rock: "#4a2a2a", border: "#f59e0b" },
    atmosphere: { fog: 0.016, sun: "#ffe3b0", sunI: 1.05, amb: "#301a1a", ambI: 0.64, fill: "#f59e0b", fillI: 0.28, motes: "embers" },
    chrome: { bg: "#1c0909", panel: "rgba(33,12,12,0.72)", inset: "rgba(14,5,5,0.55)", border: "rgba(245,158,11,0.18)", text: "#f2ded2", dim: "#b38a7a", strong: "#fff7ed", accent: "#fcd34d", accent2: "#dc2626", onAccent: "#1c1205", overlay: "rgba(14,5,5,0.74)" },
    fruits: ["lantern", "star", "cherry"],
    audio: { synth: "gong", scale: [0, 2, 4, 7, 9], base: "D3", fx: { rev: 0.5, del: 0.2 }, death: "rumble" },
  },
  DIWALI: {
    palette: { bg: "#130b20", grid: "#2c1c44", head: "#fbbf24", body: "#e879f9", food: "#fb923c", rock: "#3d2c55", border: "#f472b6" },
    atmosphere: { fog: 0.015, sun: "#ffd9f2", sunI: 1.05, amb: "#251a3a", ambI: 0.66, fill: "#fb923c", fillI: 0.30, motes: "embers" },
    chrome: { bg: "#130b20", panel: "rgba(24,14,38,0.72)", inset: "rgba(9,5,16,0.55)", border: "rgba(244,114,182,0.18)", text: "#ecd9f7", dim: "#a97fc6", strong: "#fdf4ff", accent: "#fbbf24", accent2: "#e879f9", onAccent: "#1a1005", overlay: "rgba(9,5,16,0.74)" },
    fruits: ["diya", "star", "gem"],
    audio: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "D4", fx: { rev: 0.55, del: 0.25 }, death: "bellDown" },
  },
  NEWYEAR: {
    palette: { bg: "#0a0e20", grid: "#20294c", head: "#fde68a", body: "#818cf8", food: "#fbbf24", rock: "#364161", border: "#facc15" },
    atmosphere: { fog: 0.013, sun: "#cfe0ff", sunI: 1.05, amb: "#1a2140", ambI: 0.66, fill: "#facc15", fillI: 0.28, motes: "drift" },
    chrome: { bg: "#0a0e20", panel: "rgba(14,19,42,0.72)", inset: "rgba(5,8,18,0.55)", border: "rgba(250,204,21,0.16)", text: "#dde4f8", dim: "#8b96bd", strong: "#ffffff", accent: "#fde68a", accent2: "#818cf8", onAccent: "#1a1405", overlay: "rgba(5,8,18,0.74)" },
    fruits: ["star", "gem", "cherry"],
    audio: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "C5", fx: { rev: 0.4, del: 0.2 }, death: "bellDown" },
  },
  VALENTINE: {
    palette: { bg: "#1d0f17", grid: "#3d1e2e", head: "#fda4af", body: "#f472b6", food: "#ef4444", rock: "#4e2e3d", border: "#fb7185" },
    atmosphere: { fog: 0.012, sun: "#ffd6e0", sunI: 1.08, amb: "#33202b", ambI: 0.68, fill: "#fb7185", fillI: 0.28, motes: "drift" },
    chrome: { bg: "#1d0f17", panel: "rgba(34,19,28,0.72)", inset: "rgba(15,8,12,0.55)", border: "rgba(251,113,133,0.18)", text: "#f2dde4", dim: "#b58a97", strong: "#fff5f7", accent: "#f472b6", accent2: "#ef4444", onAccent: "#1f0a12", overlay: "rgba(15,8,12,0.74)" },
    fruits: ["heart", "cherry", "gem"],
    audio: { synth: "musicbox", scale: [0, 2, 4, 7, 9], base: "F4", fx: { rev: 0.45, del: 0.15 }, death: "bellDown" },
  },
  STPATRICK: {
    palette: { bg: "#07150d", grid: "#123322", head: "#86efac", body: "#22c55e", food: "#fbbf24", rock: "#33473c", border: "#4ade80" },
    atmosphere: { fog: 0.014, sun: "#d9ffe6", sunI: 1.05, amb: "#143024", ambI: 0.70, fill: "#4ade80", fillI: 0.24, motes: "pollen" },
    chrome: { bg: "#07150d", panel: "rgba(11,27,18,0.72)", inset: "rgba(4,11,7,0.55)", border: "rgba(74,222,128,0.18)", text: "#d9f2e2", dim: "#7fae92", strong: "#f0fff6", accent: "#4ade80", accent2: "#fbbf24", onAccent: "#04140a", overlay: "rgba(4,11,7,0.74)" },
    fruits: ["shamrock", "berry", "gem"],
    audio: { synth: "pluck", scale: [0, 2, 4, 7, 9], base: "G3", fx: { rev: 0.3, del: 0.1 }, death: "pluckDown" },
  },
  EASTER: {
    palette: { bg: "#f6f1fa", grid: "#e6d9f2", head: "#f9a8d4", body: "#c4b5fd", food: "#fcd34d", rock: "#b0a8b9", border: "#f0abfc" },
    atmosphere: { fog: 0.006, sun: "#fff4e8", sunI: 1.30, amb: "#ded2e8", ambI: 0.85, fill: "#f0abfc", fillI: 0.22, motes: "pollen" },
    chrome: { bg: "#f6f1fa", panel: "rgba(255,255,255,0.76)", inset: "rgba(146,110,180,0.08)", border: "rgba(168,85,247,0.16)", text: "#4a3d5c", dim: "#8d7fa3", strong: "#241a33", accent: "#c084fc", accent2: "#f9a8d4", onAccent: "#2a1440", overlay: "rgba(240,232,248,0.78)" },
    fruits: ["egg", "berry", "cherry"],
    audio: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "G4", fx: { rev: 0.5, del: 0.1 }, death: "bellDown" },
    weatherHint: "PETALS",
  },
  JULY4: {
    palette: { bg: "#0a0e1e", grid: "#1d2b4d", head: "#f8fafc", body: "#ef4444", food: "#60a5fa", rock: "#35415e", border: "#f8fafc" },
    atmosphere: { fog: 0.013, sun: "#dce8ff", sunI: 1.05, amb: "#182242", ambI: 0.66, fill: "#ef4444", fillI: 0.30, motes: "drift" },
    chrome: { bg: "#0a0e1e", panel: "rgba(14,19,40,0.72)", inset: "rgba(5,8,17,0.55)", border: "rgba(239,68,68,0.20)", text: "#dfe6f5", dim: "#8b96b8", strong: "#ffffff", accent: "#ef4444", accent2: "#60a5fa", onAccent: "#1f0a0a", overlay: "rgba(5,8,17,0.74)" },
    fruits: ["firecracker", "star", "gem"],
    audio: { synth: "bell", scale: [0, 2, 4, 7, 9], base: "C4", fx: { rev: 0.45, del: 0.25 }, death: "bellDown" },
  },
};
const ALL_THEMES = Object.keys(THEME_REGISTRY);

// Derived views — the 2D renderer, director mirror and voxel renderer keep
// reading these exactly as before.
const THEME_PALETTES = Object.fromEntries(Object.entries(THEME_REGISTRY).map(([k, v]) => [k, v.palette]));
const THEME_ATMOSPHERE = Object.fromEntries(Object.entries(THEME_REGISTRY).map(([k, v]) => [k, v.atmosphere]));
// ---------------------------------------------------------------------------
// Sandbox mode registries.
//   SANDBOX_SKINS  — the per-theme ground/skin template the renderer reads
//     instead of hardcoding one theme's styling, so a per-theme sandbox look
//     is a data change, not a code change. Issue #63 unlocked the sandbox for
//     EVERY theme (the old SANDBOX_THEMES = ["CYBER"] phase-1 gate is gone):
//     each theme enters the infinite world with its own skin + default biome
//     rules; skins never change the world, only its look.
//       checkerDim — darker checker-tile multiplier for the ground grid
//       traceTile  — occasional glowing "circuit trace" tile color (null: none)
//       solidDim   — ground shading multiplier under district blocks
//       blockTint  — district-block color scale
//       glowProps  — true: pylons/studs render as unlit neon; false: they
//                    render as plain lit blocks (same collision footprint —
//                    skins never change the world, only its look)
//       headLight  — extra ground-light intensity riding with the worm
//       phase      — phase-through treatment for worm segments standing on
//                    phase-zone cells (solid blocks / cell-occupying props):
//                    mode "glitch" = CYBER glitch-hologram (additive core +
//                    wireframe shell + voxel-shard scatter, 60ms digital-
//                    stutter flicker); mode "fade" = plain translucency.
//                    Issue #63 custom treatments: "dissolve" = MATRIX
//                    digital-code rain, "ember" = VOLCANO molten-ember rise,
//                    "rustle" = GARDEN leaf-rustle / grass-part, "wisp" =
//                    HALLOWEEN spectral wisps, "shatter" = ARCTIC frost-
//                    shatter burst. color/wire/shard tints, base opacities,
//                    flicker rate, scale jitter, shard count, body-segment
//                    dim while phased.
//       groundY    — OPTIONAL per-cell elevation/strata hook (issue #63 work
//                    item 3): sandbox.groundYAt(seed, x, y, skin.groundY)
//                    returns the cell's visual ground height, so a theme can
//                    build stepped voxel hills, ponds, terraces natively.
//                    Profile bands: water/terrace = band heights (e.g. -0.15
//                    shallow water / +0.25 stepped terrace), waterPct/
//                    terracePct = % of cells per band, base = the remaining
//                    cells (default 0.0 meadow). The spawn safe zone always
//                    reads `base` — flat, never a step edge. Themes WITHOUT a
//                    profile read 0 everywhere: inert for flat themes by
//                    construction. Presentation-only — sensors/collision keep
//                    reading cellAt/cellSolid/propAt unchanged. GARDEN ships
//                    the Zen-garden profile (worm#55): koi-pond basins + moss
//                    terraces —
//                      groundY: { water: -0.16, base: 0, terrace: 0.24, waterPct: 9, terracePct: 14 }
//     Themes without an entry fall back to SANDBOX_SKINS.DEFAULT (plain).
// ---------------------------------------------------------------------------
const SANDBOX_SKINS = {
  CYBER: { checkerDim: 0.78, traceTile: "#155e75", solidDim: 0.62, blockTint: 1.0, glowProps: true, headLight: 3.5,
    phase: { mode: "glitch", color: "#22d3ee", wire: "#ec4899", shard: "#67e8f9", coreOpacity: 0.42, wireOpacity: 0.7, flickerHz: 16, jitter: 0.16, shards: 3, bodyDim: 0.55 } },
  MATRIX: { checkerDim: 0.74, traceTile: "#14532d", solidDim: 0.58, blockTint: 0.92, glowProps: true, headLight: 2.5,
    phase: { mode: "dissolve", color: "#4ade80", wire: "#16a34a", shard: "#bef264", coreOpacity: 0.38, wireOpacity: 0.5, flickerHz: 14, jitter: 0.1, shards: 3, bodyDim: 0.6 } },
  GARDEN: { checkerDim: 0.94, traceTile: null, solidDim: 0.76, blockTint: 0.90, glowProps: false, headLight: 0,
    // worm#55 Zen-garden strata: WATER = contiguous koi-pond basins (dark water
    // slabs + koi + rain ripples ride them), TERRACE = raised moss hills.
    groundY: { water: -0.18, base: 0, terrace: 0.28, waterPct: 16, terracePct: 20 },
    phase: { mode: "rustle", color: "#a7f3d0", wire: null, shard: "#6ee7b7", coreOpacity: 0.24, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 3, bodyDim: 0.78 } },
  VOLCANO: { checkerDim: 0.85, traceTile: "#5a3b30", solidDim: 0.76, blockTint: 0.95, glowProps: false, headLight: 2.0,
    groundY: { style: "archipelago", water: -0.23, magma: -0.1, base: 0, terrace: 0.32, waterPct: 39, terracePct: 38 },
    phase: { mode: "ember", color: "#fb923c", wire: null, shard: "#facc15", coreOpacity: 0.36, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 3, bodyDim: 0.65 } },
  ARCTIC: { checkerDim: 0.9, traceTile: null, solidDim: 0.66, blockTint: 0.85, glowProps: false, headLight: 0,
    phase: { mode: "shatter", color: "#7dd3fc", wire: "#e0f2fe", shard: "#f0f9ff", coreOpacity: 0.3, wireOpacity: 0.45, flickerHz: 10, jitter: 0.12, shards: 3, bodyDim: 0.7 } },
  DESERT: { checkerDim: 0.9, traceTile: null, solidDim: 0.64, blockTint: 0.88, glowProps: false, headLight: 0,
    phase: { mode: "fade", color: "#fcd34d", wire: null, shard: null, coreOpacity: 0.22, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.7 } },
  DUSK: { checkerDim: 0.8, traceTile: "#4c1d95", solidDim: 0.58, blockTint: 0.95, glowProps: true, headLight: 2.8,
    phase: { mode: "fade", color: "#e879f9", wire: null, shard: null, coreOpacity: 0.26, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.68 } },
  CHRISTMAS: { checkerDim: 0.84, traceTile: null, solidDim: 0.82, blockTint: 0.9, glowProps: true, headLight: 1.5,
    // Snow here reads as packed ground colour, never as a plate. The glow
    // snow-pocket slab lies coplanar with the tile top (shimmers at grazing
    // angles) and is fog-immune, so it stayed bright while the village around
    // it was obscured — the "struggling to render" white tiles. issue #250 review.
    // issue #250 fix: on bright snow, solidDim 0.6 created dark holes and
    // traceTile at 0.3 lerp created mismatched lighter patches. Raise solidDim
    // toward checkerDim parity (0.82) and remove traceTile so the snow reads
    // as one continuous solid surface.
    snowPocket: false,
    phase: { mode: "fade", color: "#f8fafc", wire: null, shard: null, coreOpacity: 0.24, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.72 } },
  HALLOWEEN: { checkerDim: 0.78, traceTile: "#581c87", solidDim: 0.55, blockTint: 0.92, glowProps: true, headLight: 4.0,
    phase: { mode: "wisp", color: "#c4b5fd", wire: null, shard: "#e9d5ff", coreOpacity: 0.22, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 2, bodyDim: 0.7 } },
  THANKSGIVING: { checkerDim: 0.86, traceTile: null, solidDim: 0.62, blockTint: 0.85, glowProps: false, headLight: 2.2,
    phase: { mode: "fade", color: "#fbbf24", wire: null, shard: null, coreOpacity: 0.22, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.7 } },
  LUNAR: { checkerDim: 0.8, traceTile: "#78350f", solidDim: 0.57, blockTint: 0.95, glowProps: true, headLight: 3.0,
    phase: { mode: "fade", color: "#fcd34d", wire: null, shard: null, coreOpacity: 0.25, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.68 } },
  DIWALI: { checkerDim: 0.82, traceTile: "#7c2d12", solidDim: 0.58, blockTint: 0.98, glowProps: true, headLight: 2.5,
    phase: { mode: "fade", color: "#fbbf24", wire: null, shard: null, coreOpacity: 0.26, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.68 } },
  NEWYEAR: { checkerDim: 0.84, traceTile: "#312e81", solidDim: 0.6, blockTint: 0.95, glowProps: true, headLight: 1.5,
    phase: { mode: "fade", color: "#fde68a", wire: null, shard: null, coreOpacity: 0.24, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.7 } },
  VALENTINE: { checkerDim: 0.86, traceTile: null, solidDim: 0.62, blockTint: 0.85, glowProps: false, headLight: 1.8,
    phase: { mode: "fade", color: "#fda4af", wire: null, shard: null, coreOpacity: 0.22, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.72 } },
  STPATRICK: { checkerDim: 0.84, traceTile: null, solidDim: 0.62, blockTint: 0.86, glowProps: false, headLight: 2.0,
    phase: { mode: "fade", color: "#86efac", wire: null, shard: null, coreOpacity: 0.22, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.72 } },
  EASTER: { checkerDim: 0.92, traceTile: null, solidDim: 0.66, blockTint: 0.8, glowProps: false, headLight: 0,
    phase: { mode: "fade", color: "#f9a8d4", wire: null, shard: null, coreOpacity: 0.2, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.74 } },
  JULY4: { checkerDim: 0.8, traceTile: "#1e3a8a", solidDim: 0.58, blockTint: 0.95, glowProps: true, headLight: 2.0,
    phase: { mode: "fade", color: "#f8fafc", wire: null, shard: null, coreOpacity: 0.26, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.68 } },
  DEFAULT: { checkerDim: 0.88, traceTile: null, solidDim: 0.55, blockTint: 0.85, glowProps: false, headLight: 0,
    phase: { mode: "fade", color: "#e2e8f0", wire: null, shard: null, coreOpacity: 0.22, wireOpacity: 0, flickerHz: 0, jitter: 0, shards: 0, bodyDim: 0.7 } },
};
function sandboxSkin(themeId) { return SANDBOX_SKINS[themeId] || SANDBOX_SKINS.DEFAULT; }

// Reactive mood palettes: while a reactive event holds, the renderer blends
// the active theme's look toward one of these (per-channel lerp, k 0..1) so
// the whole world shifts color instead of only adding weather. THINKING =
// violet "cogitation", STRAINED = hot ember, INFERNO = red alert. Keys not
// listed (motes, glow, weatherHint) pass through from the theme untouched.
const MOODS = {
  THINKING: {
    palette: { bg: "#0b0217", grid: "#210a3e", head: "#a78bfa", body: "#7c3aed", food: "#d946ef", rock: "#3b2a52", border: "#8b5cf6" },
    atmosphere: { sun: "#c4b5fd", sunI: 1.05, amb: "#2a1650", ambI: 0.66, fill: "#7c3aed", fillI: 0.34 },
  },
  STRAINED: {
    palette: { bg: "#170402", grid: "#39110a", head: "#fbbf24", body: "#ea580c", food: "#f97316", rock: "#4a2c1a", border: "#dc2626" },
    atmosphere: { sun: "#fdba74", sunI: 1.10, amb: "#3a1206", ambI: 0.62, fill: "#ea580c", fillI: 0.32 },
  },
  INFERNO: {
    palette: { bg: "#190000", grid: "#3f0505", head: "#fde047", body: "#dc2626", food: "#ff6b6b", rock: "#451a1a", border: "#ff2d2d" },
    atmosphere: { sun: "#fca5a5", sunI: 1.15, amb: "#450a0a", ambI: 0.60, fill: "#dc2626", fillI: 0.36 },
  },
};
// ---------------------------------------------------------------------------
// Dream events (issue #67). Rare world-spanning sweeps: the scheduler in
// dreams.js picks one on a seeded deterministic timeline (~90 s each) and the
// wiring in game.js applies the morph with NO user input, then resolves back
// to the captured baseline. Each entry is a full morph descriptor:
//   weather     — WEATHER_REGISTRY key applied for the sweep (restored after)
//   mood        — palette + atmosphere blend targets (same shape as MOODS —
//                 fog stays weather-owned per the renderer's mood contract,
//                 so atmospheres carry color + light intensities only;
//                 DREAM_MOODS below is the renderer-facing view)
//   audio       — synth rig override ({synth, scale, base, fx, death}); synth
//                 keys must exist in SYNTH_PROFILES (audio-profiles.js) — the
//                 golden-locked voices are referenced, never modified
//   fruit       — behavior morph: spawnMul (target-count multiplier),
//                 drift (per-tick probability of re-homing one fruit — a
//                 migration wave, not a synchronous jump),
//                 glitch (per-tick chance one fruit teleports),
//                 glowMul (fruit emissive multiplier)
// Adding a dream = adding one entry here (scheduler + validation tests pick
// it up automatically).
// ---------------------------------------------------------------------------
const DREAM_REGISTRY = {
  SOLAR_FLARE: {
    id: "SOLAR_FLARE", label: "Solar Flare",
    blurb: "A corona of warm light floods the world — fruit ripens twice as fast.",
    durationMs: 30000,
    weather: "EMBERFALL",
    mood: {
      palette: { bg: "#1a0e02", grid: "#3a2408", head: "#fde68a", body: "#f59e0b", food: "#fff7d6", rock: "#57432a", border: "#fb923c" },
      atmosphere: { sun: "#ffd9a0", sunI: 1.25, amb: "#4a2c10", ambI: 0.72, fill: "#fb923c", fillI: 0.34 },
    },
    audio: { synth: "membrane", scale: [0, 2, 4, 7, 9], base: "C3", fx: { rev: 0.22, del: 0.08 }, death: "rumble" },
    fruit: { spawnMul: 2, glowMul: 1.8 },
  },
  NEON_BLACKOUT: {
    id: "NEON_BLACKOUT", label: "Neon Blackout",
    blurb: "The grid browns out — neon gutters, fruit goes scarce, the city holds its breath.",
    durationMs: 30000,
    weather: "FOG",
    mood: {
      palette: { bg: "#020408", grid: "#0a1220", head: "#155e75", body: "#1e293b", food: "#334155", rock: "#0f172a", border: "#164e63" },
      atmosphere: { sun: "#334155", sunI: 0.5, amb: "#0b1220", ambI: 0.35, fill: "#0ea5e9", fillI: 0.12 },
    },
    audio: { synth: "eerie", scale: [0, 3, 5, 7, 10], base: "A2", fx: { rev: 0.6, del: 0.4 }, death: "glitch" },
    fruit: { spawnMul: 0.5, glowMul: 0.35 },
  },
  BLOSSOM_MIGRATION: {
    id: "BLOSSOM_MIGRATION", label: "Blossom Migration",
    blurb: "A warm front of petals crosses the world — and the fruit migrates with it.",
    durationMs: 30000,
    weather: "PETALS",
    mood: {
      palette: { bg: "#160b14", grid: "#2c1626", head: "#f9a8d4", body: "#c4b5fd", food: "#fbcfe8", rock: "#3f2a3d", border: "#f0abfc" },
      atmosphere: { sun: "#ffe4f1", sunI: 1.15, amb: "#3a2030", ambI: 0.70, fill: "#f0abfc", fillI: 0.28 },
    },
    audio: { synth: "musicbox", scale: [0, 2, 4, 7, 9], base: "G4", fx: { rev: 0.5, del: 0.2 }, death: "pluckDown" },
    fruit: { spawnMul: 1.5, drift: 0.02 },
  },
  GLITCH_ECLIPSE: {
    id: "GLITCH_ECLIPSE", label: "Glitch Eclipse",
    blurb: "An eclipse of corrupted light — matter stutters and fruit teleports through the static.",
    durationMs: 30000,
    weather: "STORM",
    mood: {
      palette: { bg: "#05010d", grid: "#1b0530", head: "#22d3ee", body: "#6d28d9", food: "#34d399", rock: "#2a1042", border: "#a3e635" },
      atmosphere: { sun: "#a5f3fc", sunI: 0.9, amb: "#241040", ambI: 0.55, fill: "#a855f7", fillI: 0.40 },
    },
    audio: { synth: "square", scale: [0, 3, 6, 7, 10], base: "C4", fx: { rev: 0.3, del: 0.35 }, death: "glitch" },
    fruit: { spawnMul: 1, glitch: 0.06 },
  },
};
// Renderer-facing view: dream id -> mood blend target (same shape MOODS uses,
// so setMood("SOLAR_FLARE") rides the existing palette-blend machinery).
const DREAM_MOODS = Object.fromEntries(Object.entries(DREAM_REGISTRY).map(([k, v]) => [k, v.mood]));
// Issue #200: the intended dream presentation is the SUBTLER one — the
// renderer caps a dream's palette/atmosphere blend at this fraction of the
// full morph (reactive moods keep their full-intensity blend). Keeps the
// sweep readable against the theme without flooding the whole world.
const DREAM_MOOD_INTENSITY = 0.55;
// stem/leaf/gold are fixed). Adding a fruit = adding one shape here.
const FRUIT_SHAPES = {
  amberFig: [[0.5,0.35,0.5,0,0.29,0,"food"], [0.38,0.16,0.38,0,0.52,0,"gold"], [0.19,0.13,0.19,0,0.65,0,"lite"], [0.21,0.06,0.14,0.11,0.73,0,"leaf"]],
  sunstone: [[0.32,0.58,0.32,0,0.36,0,"food"], [0.18,0.14,0.18,0,0.72,0,"lite"], [0.18,0.34,0.18,-0.23,0.24,0.09,"gold"], [0.16,0.24,0.16,0.2,0.19,-0.12,"gold"]],
  apple:  [[0.52, 0.48, 0.52, 0, 0.30, 0, "food"], [0.30, 0.22, 0.30, 0.06, 0.58, 0.02, "lite"], [0.08, 0.18, 0.08, -0.02, 0.70, 0, "stem"], [0.18, 0.06, 0.12, 0.14, 0.68, 0, "leaf"]],
  cherry: [[0.30, 0.30, 0.30, -0.16, 0.24, 0.06, "food"], [0.28, 0.28, 0.28, 0.16, 0.26, -0.06, "lite"], [0.05, 0.26, 0.05, -0.10, 0.50, 0.02, "stem"], [0.05, 0.26, 0.05, 0.12, 0.52, -0.02, "stem"]],
  star:   [[0.26, 0.26, 0.26, 0, 0.34, 0, "gold"], [0.15, 0.15, 0.15, 0.21, 0.34, 0, "gold"], [0.15, 0.15, 0.15, -0.21, 0.34, 0, "gold"], [0.15, 0.15, 0.15, 0, 0.34, 0.21, "gold"], [0.15, 0.15, 0.15, 0, 0.34, -0.21, "gold"]],
  gem:    [[0.34, 0.46, 0.34, 0, 0.30, 0, "food"], [0.22, 0.20, 0.22, 0, 0.60, 0, "lite"]],
  // Cyber Data Core: gunmetal corner brackets around a glowing core with
  // three orbiting micro-voxels (the fruit spin carries the orbit).
  datacore: [
    [0.36, 0.36, 0.36, 0, 0.36, 0, "food"],
    [0.13, 0.13, 0.13, 0.28, 0.62, 0.28, "chrome"],
    [0.13, 0.13, 0.13, -0.28, 0.62, 0.28, "chrome"],
    [0.13, 0.13, 0.13, 0.28, 0.62, -0.28, "chrome"],
    [0.13, 0.13, 0.13, -0.28, 0.62, -0.28, "chrome"],
    [0.13, 0.13, 0.13, 0.28, 0.14, 0.28, "chrome"],
    [0.13, 0.13, 0.13, -0.28, 0.14, 0.28, "chrome"],
    [0.13, 0.13, 0.13, 0.28, 0.14, -0.28, "chrome"],
    [0.13, 0.13, 0.13, -0.28, 0.14, -0.28, "chrome"],
    [0.09, 0.09, 0.09, 0.46, 0.38, 0, "lite"],
    [0.09, 0.09, 0.09, -0.23, 0.38, 0.4, "lite"],
    [0.09, 0.09, 0.09, -0.23, 0.38, -0.4, "lite"],
  ],
  berry:  [[0.40, 0.38, 0.40, 0, 0.26, 0, "food"], [0.26, 0.24, 0.26, 0.04, 0.50, -0.03, "lite"], [0.10, 0.10, 0.10, -0.02, 0.66, 0.02, "leaf"]],
  // Holiday shapes — roles are palette-driven (food/lite) or fixed
  // (stem/leaf/gold), so each theme's food color tints its own treats.
  gift:       [[0.50, 0.40, 0.50, 0, 0.26, 0, "lite"], [0.54, 0.09, 0.12, 0, 0.30, 0, "gold"], [0.12, 0.09, 0.54, 0, 0.30, 0, "gold"], [0.16, 0.12, 0.16, 0, 0.52, 0, "gold"]],
  candyCane:  [[0.12, 0.46, 0.12, 0, 0.28, 0, "lite"], [0.12, 0.12, 0.12, 0, 0.56, -0.10, "lite"], [0.12, 0.12, 0.12, 0, 0.60, -0.20, "lite"], [0.12, 0.12, 0.12, 0, 0.52, -0.27, "food"]],
  pumpkin:    [[0.50, 0.42, 0.50, 0, 0.26, 0, "food"], [0.34, 0.30, 0.34, 0, 0.30, 0, "food"], [0.09, 0.16, 0.09, 0, 0.54, 0, "stem"]],
  heart:      [[0.18, 0.18, 0.18, -0.11, 0.44, 0, "food"], [0.18, 0.18, 0.18, 0.11, 0.44, 0, "food"], [0.22, 0.22, 0.22, 0, 0.30, 0, "food"], [0.12, 0.16, 0.12, 0, 0.14, 0, "food"]],
  shamrock:   [[0.16, 0.09, 0.16, -0.10, 0.30, 0.02, "leaf"], [0.16, 0.09, 0.16, 0.10, 0.30, 0.02, "leaf"], [0.16, 0.09, 0.16, 0, 0.30, -0.12, "leaf"], [0.06, 0.22, 0.06, 0, 0.14, 0.08, "stem"]],
  egg:        [[0.36, 0.44, 0.36, 0, 0.28, 0, "lite"], [0.40, 0.09, 0.40, 0, 0.30, 0, "food"]],
  firecracker:[[0.16, 0.44, 0.16, 0, 0.28, 0, "gold"], [0.05, 0.14, 0.05, 0, 0.57, 0, "stem"], [0.11, 0.11, 0.11, 0, 0.68, 0, "food"]],
  lantern:    [[0.34, 0.40, 0.34, 0, 0.32, 0, "food"], [0.42, 0.07, 0.42, 0, 0.56, 0, "gold"], [0.42, 0.07, 0.42, 0, 0.10, 0, "gold"], [0.06, 0.14, 0.06, 0, 0.00, 0, "lite"]],
  diya:       [[0.38, 0.15, 0.38, 0, 0.13, 0, "gold"], [0.12, 0.16, 0.12, 0, 0.28, 0, "lite"], [0.07, 0.11, 0.07, 0, 0.40, 0, "food"]],
};

// Weather is a presentation-layer axis (client-side only; the WASI director
// contract is unchanged). rain = fraction of the instanced streak pool that
// is active; fogMul scales the theme fog; vignette darkens the arena edges;
// flash enables storm lightning; snow renders round flakes instead of
// streaks; rainColor tints the streaks (lava rain, embers, meteors…);
// rise flips particles upward (ember fall, fireflies); speed overrides the
// fall/rise rate; glow raises opacity for luminous particles.
// Physics layer (src/rigs/weatherfx.js): splash enables landing bursts;
// residue names the ground mark particles leave ("wet" sheen, "snow"
// accumulation, "lava" cooling puddles, "ash" dusting, "petals" specks,
// "scorch" impact marks, "ember" transient ignition glow); sheen makes
// ground/decor read wet-reflective (WETFOG); dark dims the lights and
// thickens the murk (FOG); bright lifts the town's light rig so snow gleams
// icy-white against the dark city (SNOW/SNOWSTORM — Dusk: the sky itself stays
// locked pitch-black, snow's whiteness lives in the LIGHTING, not the sky);
// wind/gust drive the blizzard slant in the renderer's snow branch
// (SNOWSTORM); pockets flags the Vegas lit-snow landmark hotspots
// (SNOW/SNOWSTORM). brokenCity flags the EERIE horror-cyberpunk town rig.
// Adding weather = adding one entry here.
const WEATHER_REGISTRY = {
  CLEAR: { rain: 0, fogMul: 1.0, vignette: 0, sound: "chime" },
  RAIN: { rain: 0.5, fogMul: 1.45, vignette: 0.16, sound: "swell", residue: "wet", splash: true },
  STORM: { rain: 1.0, fogMul: 1.85, vignette: 0.30, flash: true, sound: "rumble", residue: "wet", splash: true },
  HURRICANE: { rain: 1.0, fogMul: 1.9, vignette: 0.34, flash: true, sound: "rumble", rainColor: "#8aa0b8", speed: 12, residue: "wet", splash: true },
  FOG: { rain: 0, fogMul: 3.8, vignette: 0.54, sound: "air", dark: true },
  WETFOG: { rain: 0.18, fogMul: 3.0, vignette: 0.42, sound: "air", rainColor: "#9fb3c2", speed: 2.2, residue: "wet", splash: true, sheen: true },
  // EERIE: horror-cyberpunk (Dusk: FNAF/Poppy Playtime — a dying, trapped-in
  // it town). Registry tints ride the SNOW pass's applySceneColors blend:
  // fogColor/clearColor toward dead industrial green-black, lightTint toward
  // cold dead fluorescent green-grey, fillTint toward bruised rust/sodium,
  // decorFog makes the towers loom as half-swallowed silhouettes, lightMul
  // crushes ambient/sun into chiaroscuro, and the brokenCity rig (citylife)
  // runs the dead-power-grid state machine + animatronic worm pass.
  EERIE: { rain: 0, fogMul: 3.3, vignette: 0.78, dim: true, sound: "air", brokenCity: true,
    fogColor: "#060908", colorBlend: 0.88, lightTint: "#4d5a45", lightBlend: 0.82,
    fillTint: "#7a4a1e", fillBlend: 0.8, lightMul: 0.26, decorFog: true },
  // SNOW/SNOWSTORM: "Vegas at night" dark winter (Dusk): sky/fog stay locked
  // to pal.bg — no fogColor/colorBlend — so the city is always isolated in a
  // pitch-black void. Cool-white lightTint/fillTint light only the town
  // surfaces (snow gleams icy-white against dark buildings, never brightens
  // the sky), fogMul stays light for subtle night depth (never whiteout
  // murk), decorFog stays off so distant towers keep crisp neon outlines.
  // snowCover (0..1) drives the town snow-cap buildup; SNOWSTORM adds
  // blizzard (dedicated dense particle pool + gust sheets) and pockets
  // (Vegas lit-snow hotspots at CYBER landmarks).
  SNOW: { rain: 0.7, fogMul: 1.1, vignette: 0.10, snow: true, bright: true, sound: "shimmer", residue: "snow", splash: true, pockets: true,
    lightTint: "#dce9f7", lightBlend: 0.4, snowCover: 0.45 },
  SNOWSTORM: { rain: 1.0, fogMul: 1.35, vignette: 0.22, snow: true, bright: true, wind: 2.6, gust: 0.9, sound: "rumble", speed: 3.4, residue: "snow", splash: false,
    blizzard: true, pockets: true, gridBlackout: true, lightTint: "#e6f0fa", lightBlend: 0.78, fillTint: "#cbdcf0", fillBlend: 0.85, snowCover: 1 },
  LAVARAIN: { rain: 0.55, fogMul: 1.5, vignette: 0.16, sound: "rumble", rainColor: "#ff6a2a", speed: 7.5, glow: true, residue: "lava", splash: true },
  EMBERFALL: { rain: 0.9, fogMul: 1.56, vignette: 0.26, emberFurnace: true, sheenKey: "ember", decorFog: true,
    fogColor: "#381207", colorBlend: 0.72, lightTint: "#fb923c", lightBlend: 0.72, fillTint: "#ef4444", fillBlend: 0.80, lightMul: 0.80,
    snowCover: 0.68, capColor: "#7c2d12", capEmissive: "#ff5a1f", capEmissiveI: 0.72,
    sound: "shimmer", rainColor: "#fb923c", rise: true, wind: 2.2, gust: 1.2, speed: 1.45, glow: true, residue: "ember" },
  PETALS: { rain: 0, fogMul: 1.38, vignette: 0.12, snow: true, wind: 3.8, gust: 2.2, sheenKey: "petals",
    fogColor: "#33142e", colorBlend: 0.56, lightTint: "#fbcfe8", lightBlend: 0.64, fillTint: "#f472b6", fillBlend: 0.72, lightMul: 1.14,
    snowCover: 0.85, capColor: "#fbcfe8", capEmissive: "#f472b6", capEmissiveI: 0.36,
    sound: "air", rainColor: "#f9a8d4", speed: 1.05, residue: "petals", splash: true },
  FIREFLIES: { rain: 0.35, fogMul: 1.42, vignette: 0.22, dark: true, lightMul: 0.54, fireflyGlow: true, sheenKey: "fireflies", decorFog: true,
    fogColor: "#0e1526", colorBlend: 0.52, lightTint: "#67e8f9", lightBlend: 0.42, fillTint: "#ec4899", fillBlend: 0.54,
    sound: "shimmer", rainColor: "#22d3ee", rise: true, speed: 0.45, glow: true, residue: "ember" },
  AURORA: { rain: 0, fogMul: 1.28, vignette: 0.18, dark: true, lightMul: 0.60, auroraLight: true, sheenKey: "aurora", decorFog: true,
    fogColor: "#0c1428", colorBlend: 0.38, lightTint: "#22d3ee", lightBlend: 0.32, fillTint: "#ec4899", fillBlend: 0.38,
    sound: "shimmer", rainColor: "#22d3ee", rise: true, speed: 0.4, glow: true },
  METEORS: { rain: 0, fogMul: 1.32, vignette: 0.22, meteorLoom: true, sheenKey: "meteor", decorFog: true,
    fogColor: "#140e24", colorBlend: 0.48, lightTint: "#67e8f9", lightBlend: 0.44, fillTint: "#ec4899", fillBlend: 0.56, lightMul: 0.72,
    sound: "swell", rainColor: "#22d3ee", speed: 12.5, glow: true, meteor: true, residue: "scorch", splash: true },
  ASHFALL: { rain: 0.8, fogMul: 1.3, vignette: 0.18, snow: true, sound: "air", rainColor: "#9ca3af", speed: 0.8, residue: "ash", splash: true },
};

// Theme-native meteor styling (worm#220). The METEORS spectacle (weatherfx.js
// rock/holo/rings/trails + renderer.js meteorLoom lighting) resolves its
// palette through this table instead of a CYBER-vs-rest branch, so each theme
// owns a meteor identity that cannot bleed:
//   CYBER   — neon cyan/magenta holographic containment (the pre-#220 look)
//   GARDEN  — emerald/jade celestial event (green cores, jade trails,
//             mint impact flashes; harmonizes with the garden's #56a082 body)
//   DEFAULT — molten orange/red re-entry (VOLCANO + every unstyled theme)
// Colors are numbers for THREE.Color.set(); flash/spark/sheet are hex strings
// (sparkBurst / flash tint take strings). Field semantics:
//   rockEmissive/rockEmissiveI/rock — giant rock ball material
//   holoA/holoB                     — holo shell lerp pair (equal ⇒ solid)
//   shell                           — outer projection shell
//   rings[4]/ringInnerMul           — scan-ring colors + inner-ring dim
//   trailCore/trailA/trailB         — falling-rock trail (seg0 core, seg1/2)
//   trailParity                     — swap A/B per meteor index (neon/jade shimmer)
//   trailBase/trailStep             — per-segment fade profile
//   bowA/bowB/bowLerp/bowMul      — re-entry bow glow (lerped toward white)
//   wakeA/wakeB/wakeMul             — trailing re-entry wake
//   sparkA/sparkB                   — landing spark colors (hex strings)
//   flash                           — screen flash tint (hex string)
//   sheet                           — cloud sheet color (hex string)
//   loom*                           — renderer meteorLoom sky lighting
const METEOR_STYLES = Object.freeze({
  CYBER: Object.freeze({
    id: "cyber-neon",
    natural: false,
    rockEmissive: 0x1e1938, rockEmissiveI: 0.30, rock: 0x36364a,
    holoA: 0x22d3ee, holoB: 0xec4899, shell: 0xec4899,
    rings: Object.freeze([0x22d3ee, 0xec4899, 0x22d3ee, 0xec4899]), ringInnerMul: 0.78,
    trailCore: 0xe0f2fe, trailA: 0x22d3ee, trailB: 0xec4899, trailParity: true,
    trailBase: 0.76, trailStep: 0.20,
    bowA: 0x22d3ee, bowB: 0xec4899, bowLerp: 0.42, bowMul: 0.82,
    wakeA: 0xec4899, wakeB: 0x22d3ee, wakeMul: 0.75,
    sparkA: "#22d3ee", sparkB: "#ec4899",
    flash: "#22d3ee", sheet: "#a5b4fc",
    loomL: 0x22d3ee, loomR: 0xec4899,
    loomLBase: 1.45, loomLAmp: 0.40, loomRBase: 1.25, loomRAmp: 0.35, loomRAlt: true,
    loomEmisA: 0x0e4d64, loomEmisB: 0x631742, loomEmisBlend: 0.65,
    loomEmisBase: 0.11, loomEmisAmp: 0.05, loomEmisSandK: 0.8,
  }),
  GARDEN: Object.freeze({
    id: "garden-jade",
    natural: true,
    rockEmissive: 0x092e1f, rockEmissiveI: 0.24, rock: 0x454f47,
    rockPal: Object.freeze([0x475049, 0x39423c, 0x576158, 0x2d3832]),
    holoA: 0x34d399, holoB: 0xa7f3d0, shell: 0x6ee7b7,
    rings: Object.freeze([0x34d399, 0xa7f3d0, 0x34d399, 0x10b981]), ringInnerMul: 0.8,
    trailCore: 0xd1fae5, trailA: 0x34d399, trailB: 0x059669, trailParity: true,
    trailBase: 0.78, trailStep: 0.21,
    bowA: 0x34d399, bowB: 0x6ee7b7, bowLerp: 0.45, bowMul: 0.85,
    wakeA: 0x10b981, wakeB: 0x34d399, wakeMul: 0.78,
    sparkA: "#6ee7b7", sparkB: "#a7f3d0",
    flash: "#6ee7b7", sheet: "#bbf7d0",
    loomL: 0x34d399, loomR: 0xa7f3d0,
    loomLBase: 1.35, loomLAmp: 0.35, loomRBase: 1.15, loomRAmp: 0.30, loomRAlt: true,
    loomEmisA: 0x0c3b2c, loomEmisB: 0x14532d, loomEmisBlend: 0.6,
    loomEmisBase: 0.10, loomEmisAmp: 0.05, loomEmisSandK: 0.8,
  }),
  VOLCANO: Object.freeze({
    id: "volcano-molten",
    natural: true,
    rockEmissive: 0x5c1408, rockEmissiveI: 0.28, rock: 0x3b3433,
    rockPal: Object.freeze([0x3b3433, 0x2c2627, 0x4b403d, 0x231d1e]),
    holoA: 0xff3b1f, holoB: 0xdc2626, shell: 0xfb923c,
    rings: Object.freeze([0xff3b1f, 0xfb923c, 0xdc2626, 0xff5a1f]), ringInnerMul: 1.0,
    trailCore: 0xfde047, trailA: 0xff3b1f, trailB: 0xdc2626, trailParity: false,
    trailBase: 0.80, trailStep: 0.22,
    bowA: 0xff5a1f, bowB: 0xfb923c, bowLerp: 0.40, bowMul: 0.95,
    wakeA: 0xff3b1f, wakeB: 0xdc2626, wakeMul: 0.88,
    sparkA: "#ff3b1f", sparkB: "#fb923c",
    flash: "#ff3b1f", sheet: "#dc2626",
    loomL: 0xff3b1f, loomR: 0xdc2626,
    loomLBase: 1.85, loomLAmp: 0.42, loomRBase: 1.15, loomRAmp: 0.30, loomRAlt: false,
    loomEmisA: 0x7f1d1d, loomEmisB: 0x991b1b, loomEmisBlend: 0.5,
    loomEmisBase: 0.18, loomEmisAmp: 0.06, loomEmisSandK: 0.85,
  }),
  DEFAULT: Object.freeze({
    id: "molten",
    natural: false,
    rockEmissive: 0x5c180a, rockEmissiveI: 0.36, rock: 0x453b42,
    holoA: 0xff6a2a, holoB: 0xff6a2a, shell: 0xfb923c,
    rings: Object.freeze([0xff7a2f, 0xfde047, 0xff7a2f, 0xff5a1f]), ringInnerMul: 1.0,
    trailCore: 0xfde047, trailA: 0xff6a2a, trailB: 0xdc2626, trailParity: false,
    trailBase: 0.80, trailStep: 0.22,
    bowA: 0xfef08a, bowB: 0xfef08a, bowLerp: 0.45, bowMul: 1.0,
    wakeA: 0xfb923c, wakeB: 0xff5a1f, wakeMul: 0.85,
    sparkA: "#ff7a2f", sparkB: "#ff7a2f",
    flash: "#ff7a2f", sheet: "#ff5a1f",
    loomL: 0xff5a1f, loomR: 0xdc2626,
    loomLBase: 2.0, loomLAmp: 0.45, loomRBase: 1.05, loomRAmp: 0.30, loomRAlt: false,
    loomEmisA: 0x991b1b, loomEmisB: 0x991b1b, loomEmisBlend: 0,
    loomEmisBase: 0.20, loomEmisAmp: 0.06, loomEmisSandK: 0.85,
  }),
});
function meteorStyle(themeId) {
  return METEOR_STYLES[themeId] || METEOR_STYLES.DEFAULT;
}

const SPEED_MS = { SLOW: 155, NORMAL: 95, TURBO: 52 };
const FOOD_COUNT = { SINGLE: 1, FEAST: 6, FRENZY: 12 };
const COLS = 22, ROWS = 16;
// Endless-mode length cap (worm#99): in endless play (any mode) the worm never
// grows past this many segments — fruit past the cap still scores/bursts/sfx,
// the tail just pops anyway. LLM drive caps here UNCONDITIONALLY (the
// overgrowth fix); tunable.
const ENDLESS_MAX_LENGTH = 40;
const DIRS = [
  { x: 1, y: 0 },  // 0: RIGHT
  { x: 0, y: 1 },  // 1: DOWN
  { x: -1, y: 0 }, // 2: LEFT
  { x: 0, y: -1 }, // 3: UP
];
/** @type {[RegExp, string, string][]} */
const WORLD_CUES = [
  // speed — negations first so "not so fast" reads SLOW, not TURBO
  [/no turbo|not (?:so )?fast|don'?t (?:go )?turbo|ease off|slow(?:er|ing)? it down|cut the speed/i, "speed", "SLOW"],
  [/turbo|hyper|zoom|blazing|rapid|speed ?up|faster|quicker|full (?:speed|throttle)|floor it|gas it|max(?:imum)? speed|warp/i, "speed", "TURBO"],
  [/slow|zen|calm|chill|leisurely|snail|relaxed|slower|low(?:er)? speed|turtle|meditat|serene/i, "speed", "SLOW"],
  [/normal(?:ly)?|default|medium|steady|balanced|standard|middle/i, "speed", "NORMAL"],
  // theme — holiday/extended cues come first so "christmas winter" reads
  // CHRISTMAS, not ARCTIC's generic "winter"; first hit per attribute wins.
  [/christmas|xmas|santa(?: ?clause)?|reindeer|nutcracker|jingle ?bells|mistletoe|yule/i, "theme", "CHRISTMAS"],
  [/halloween|spooky|pumpkin|jack.?o.?lantern|haunted|creepy|horror|gothic|witch|spectre|phantom/i, "theme", "HALLOWEEN"],
  [/thanksgiving|harvest|turkey|pilgrim|autumn feast|giving thanks/i, "theme", "THANKSGIVING"],
  [/lunar|chinese new year|lantern festival|year of the|red envelope|spring festival/i, "theme", "LUNAR"],
  [/diwali|\bdiya\b|deepavali|deepawali|festival of lights|rangoli|hindu new year/i, "theme", "DIWALI"],
  [/new ?year|countdown|millennium|\bnye\b/i, "theme", "NEWYEAR"],
  [/valentine|cupid|romantic?|sweetheart|\blove\w*|be my/i, "theme", "VALENTINE"],
  [/st\.? ?patricks?|shamrock|clover|leprechaun|irish|luck of the irish/i, "theme", "STPATRICK"],
  [/easter|bunny|egg hunt|pastel|easter egg|hot cross bun/i, "theme", "EASTER"],
  [/july ?4|fourth of july|fireworks|independence/i, "theme", "JULY4"],
  [/cyber|neon|synth|retro ?wave|vapor ?wave|electric|night ?city|futura?listic|80s?|arcade|glow/i, "theme", "CYBER"],
  [/matrix|hacker|terminal|green (?:code|rain|screen)|code ?rain|mainframe|glitch|digits|binary/i, "theme", "MATRIX"],
  [/garden|floral|meadow|pastoral|bloom|spring|botanic|countryside|farm|picnic|pollen|blossom/i, "theme", "GARDEN"],
  [/volcano|lava|magma|inferno|fire|molten|ember|ash|hellscape|fiery|burning|blaze/i, "theme", "VOLCANO"],
  [/arctic|frozen|\bice\b|icy|glacier|tundra|snowy|winter|frost|subzero|polar/i, "theme", "ARCTIC"],
  [/dusk|sunset|twilight|nightfall|evening sky|purple sky/i, "theme", "DUSK"],
  // walls — negations first so "no portals" reads SOLID, not WRAP
  [/no portals?|no wrap|don'?t wrap|solid walls?|closed (?:walls|arena)|hard walls?|walled|fenced|bounded|crash/i, "walls", "SOLID"],
  [/wrap|portal|edgeless|infinite|wraparound|ghost walls?|pass through|through the walls/i, "walls", "WRAP"],
  // obstacles — negations first so "no obstacles" reads CLEAR, not MAZE
  [/no (?:rocks|obstacles|hazards|traps)|without (?:rocks|obstacles|hazards|traps)|obstacle-free|free of/i, "obstacles", "CLEAR"],
  [/maze|labyrinth|rocky|pillars|hazards|traps|minefield|gauntlet|dodge|spikes|danger/i, "obstacles", "MAZE"],
  [/clear|open|empty|blank|clean|safe|unguarded/i, "obstacles", "CLEAR"],
  // food — negations first so "no apples" reads SINGLE
  [/no apples|zero apples|without apples/i, "food", "SINGLE"],
  [/frenzy|swarm|lots? of|tons?|heaps?|butt-?load|multiplying|endless|countless/i, "food", "FRENZY"],
  [/feast|banquet|abundant|bountiful|plentiful|plenty|more apples|extra apples|rich/i, "food", "FEAST"],
  [/single|lone|one apple|only one|just one|scarce|rare|solitary/i, "food", "SINGLE"],
  // weather — presentation layer only; negations first so they win, then
  // specific genera before generic ones so "snowstorm" reads SNOWSTORM
  // and not plain SNOW.
  [/no rain|no storm|no snow|clear skies|sunshine|dry(?: out)?/i, "weather", "CLEAR"],
  [/hurricane|cyclone|typhoon|tropical storm|category ?5/i, "weather", "HURRICANE"],
  [/snow ?storm|blizzard|whiteout|avalanche/i, "weather", "SNOWSTORM"],
  [/lava rain|molten rain|erupting rain/i, "weather", "LAVARAIN"],
  [/wet fog|dripping (?:mist|fog|air)|saturated|humid mist/i, "weather", "WETFOG"],
  [/eerie|spooky (?:fog|mist)|silent hill|creeping mist|creepy fog|ghostly mist/i, "weather", "EERIE"],
  [/ember ?fall|falling embers|drifting embers|embers? (?:rain|shower)/i, "weather", "EMBERFALL"],
  [/petals|flower (?:field|drift|storm)|cherry blossom|sakura/i, "weather", "PETALS"],
  [/firefl(?:y|ies)|lightning bugs|glow ?worms|glowbugs/i, "weather", "FIREFLIES"],
  [/aurora|northern lights|southern lights|borealis/i, "weather", "AURORA"],
  [/meteor|shooting star|starfall|comet/i, "weather", "METEORS"],
  [/ash ?fall|falling ash|volcanic ash|ash clouds/i, "weather", "ASHFALL"],
  [/storm|thunder|lightning|tempest|downpour|monsoon/i, "weather", "STORM"],
  [/snow|snowy|frost|winter|glacier|arctic/i, "weather", "SNOW"],
  [/fog|foggy|mist|haze|murk|overcast/i, "weather", "FOG"],
  [/rain|drizzle|shower|sprinkle|precip|wet season/i, "weather", "RAIN"],
];

// Theme weather feature flags & resolution helpers.
// Themes without `weatherSupport` accept every weather (CYBER and legacy
// themes stay untouched). Themes with `weatherSupport` gate unsupported
// weathers cleanly and can ship per-weather lighting/fog overrides.
function isWeatherSupported(themeId, weatherId) {
  const t = THEME_REGISTRY[themeId];
  if (!t || !Array.isArray(t.weatherSupport)) return true;
  return t.weatherSupport.includes(weatherId);
}
function resolveThemeWeather(themeId, weatherId) {
  if (isWeatherSupported(themeId, weatherId)) return weatherId;
  const t = THEME_REGISTRY[themeId];
  if (t && t.weatherHint && isWeatherSupported(themeId, t.weatherHint)) return t.weatherHint;
  if (t && Array.isArray(t.weatherSupport) && t.weatherSupport.length) return t.weatherSupport[0];
  return "CLEAR";
}
const _effectiveWeatherCache = new Map();
function effectiveWeather(themeId, weatherId) {
  const resolved = resolveThemeWeather(themeId, weatherId);
  const key = themeId + "|" + resolved;
  const hit = _effectiveWeatherCache.get(key);
  if (hit) return hit;
  const base = WEATHER_REGISTRY[resolved] || WEATHER_REGISTRY.CLEAR;
  const ov = THEME_REGISTRY[themeId] && THEME_REGISTRY[themeId].weatherOverrides && THEME_REGISTRY[themeId].weatherOverrides[resolved];
  const merged = ov ? { ...base, ...ov } : base;
  _effectiveWeatherCache.set(key, merged);
  return merged;
}
function wormStyleOf(themeId) {
  const t = THEME_REGISTRY[themeId];
  return (t && t.wormStyle) || "blocky";
}
function defaultCutawayOf(themeId) {
  const t = THEME_REGISTRY[themeId];
  return t && typeof t.buildingCutaway === "boolean" ? t.buildingCutaway : true;
}

export { SPEEDS, THEMES, WALLS, OBSTACLES, FOODS, THEME_REGISTRY, THEME_PALETTES, THEME_ATMOSPHERE, MOODS, ALL_THEMES, FRUIT_SHAPES, WEATHER_REGISTRY, SPEED_MS, FOOD_COUNT, COLS, ROWS, DIRS, ENDLESS_MAX_LENGTH, WORLD_CUES, SANDBOX_SKINS, sandboxSkin, DREAM_REGISTRY, DREAM_MOODS, DREAM_MOOD_INTENSITY, isWeatherSupported, resolveThemeWeather, effectiveWeather, wormStyleOf, defaultCutawayOf, METEOR_STYLES, meteorStyle };
