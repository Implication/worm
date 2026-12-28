// Theme-specific reactive color grading and native rig response profiles.

export const THEME_MOODS = {
  CYBER_SIGNAL: {
    palette: { bg: "#07101f", grid: "#123047", head: "#22d3ee", body: "#6366f1", food: "#f43f5e", rock: "#26334d", border: "#ec4899" },
    atmosphere: { fog: 0.012, fogColor: "#07101f", sun: "#67e8f9", sunI: 1.10, amb: "#102a43", ambI: 0.58, fill: "#ec4899", fillI: 0.34 },
  },
  CYBER_SCAN: {
    palette: { bg: "#100b24", grid: "#312e81", head: "#a78bfa", body: "#6366f1", food: "#f472b6", rock: "#2e1065", border: "#22d3ee" },
    atmosphere: { fog: 0.018, fogColor: "#171032", sun: "#c4b5fd", sunI: 1.00, amb: "#1e1b4b", ambI: 0.52, fill: "#ec4899", fillI: 0.42 },
  },
  CYBER_BLACKOUT: {
    palette: { bg: "#18051f", grid: "#4c1d95", head: "#22d3ee", body: "#7c3aed", food: "#fb7185", rock: "#3b0764", border: "#f43f5e" },
    atmosphere: { fog: 0.024, fogColor: "#25082d", sun: "#67e8f9", sunI: 1.15, amb: "#2e1065", ambI: 0.48, fill: "#f43f5e", fillI: 0.50 },
  },
  GARDEN_BLOOM: {
    palette: { bg: "#16221e", grid: "#364f3b", head: "#f6eee0", body: "#56a082", food: "#f97316", rock: "#7a867e", border: "#d94336" },
    atmosphere: { fog: 0.014, fogColor: "#241d22", sun: "#fff0f4", sunI: 1.20, amb: "#31463b", ambI: 0.78, fill: "#f9a8d4", fillI: 0.38 },
  },
  GARDEN_RAIN: {
    palette: { bg: "#14201c", grid: "#29483a", head: "#d9f99d", body: "#56a082", food: "#fbbf24", rock: "#4d5f52", border: "#86efac" },
    atmosphere: { fog: 0.022, fogColor: "#14201c", sun: "#c8dcd4", sunI: 1.00, amb: "#1e2c26", ambI: 0.68, fill: "#f5a623", fillI: 0.40 },
  },
  GARDEN_STORM: {
    palette: { bg: "#0e1718", grid: "#1f3b2c", head: "#f9a8d4", body: "#34d399", food: "#fbbf24", rock: "#263b32", border: "#d94336" },
    atmosphere: { fog: 0.030, fogColor: "#0e1718", sun: "#9fb5c2", sunI: 0.82, amb: "#14201c", ambI: 0.55, fill: "#f59e0b", fillI: 0.48 },
  },
  VOLCANO_EMBER: {
    palette: { bg: "#191a2a", grid: "#35303a", head: "#e69960", body: "#514554", food: "#fde68a", rock: "#74534b", border: "#dd784b" },
    atmosphere: { fog: 0.014, fogColor: "#442936", sun: "#ffdfc4", sunI: 1.25, amb: "#586b83", ambI: 0.90, fill: "#f69b61", fillI: 0.58 },
  },
  VOLCANO_ASH: {
    palette: { bg: "#292631", grid: "#49414b", head: "#c9cf8e", body: "#6b5d67", food: "#d6c26a", rock: "#4a4148", border: "#b9b2c8" },
    atmosphere: { fog: 0.024, fogColor: "#514859", sun: "#ede5be", sunI: 0.90, amb: "#3f3a46", ambI: 0.68, fill: "#b9b2c8", fillI: 0.32 },
  },
  VOLCANO_ERUPTION: {
    palette: { bg: "#190000", grid: "#3f0505", head: "#fde047", body: "#dc2626", food: "#ff6b6b", rock: "#451a1a", border: "#ff2d2d" },
    atmosphere: { fog: 0.030, fogColor: "#542a2c", sun: "#fca5a5", sunI: 1.10, amb: "#450a0a", ambI: 0.55, fill: "#dc2626", fillI: 0.42 },
  },
  ARCTIC_AURORA: {
    palette: { bg: "#0d1b2a", grid: "#164e63", head: "#a7f3d0", body: "#38bdf8", food: "#c4b5fd", rock: "#334155", border: "#67e8f9" },
    atmosphere: { fog: 0.012, fogColor: "#0d1b2a", sun: "#a7f3d0", sunI: 0.65, amb: "#164e63", ambI: 0.52, fill: "#c4b5fd", fillI: 0.62 },
  },
  ARCTIC_WHITEOUT: {
    palette: { bg: "#c4d8e8", grid: "#dbeaf6", head: "#0ea5e9", body: "#7dd3fc", food: "#f472b6", rock: "#94a3b8", border: "#e0f2fe" },
    atmosphere: { fog: 0.018, fogColor: "#d6eafa", sun: "#f8fcff", sunI: 1.15, amb: "#bcd8ec", ambI: 0.82, fill: "#93d5f6", fillI: 0.42 },
  },
  ARCTIC_BLIZZARD: {
    palette: { bg: "#0e1a2b", grid: "#164e63", head: "#e0f2fe", body: "#38bdf8", food: "#a5f3fc", rock: "#475569", border: "#7dd3fc" },
    atmosphere: { fog: 0.026, fogColor: "#dceaf5", sun: "#f1f7fd", sunI: 1.20, amb: "#164e63", ambI: 0.62, fill: "#bae6fd", fillI: 0.55 },
  },
  DUSK_FIREFLIES: {
    palette: { bg: "#271d3a", grid: "#555b5c", head: "#fde4c8", body: "#8c6d8e", food: "#fbbf24", rock: "#54495e", border: "#fda4af" },
    atmosphere: { fog: 0.012, fogColor: "#271d3a", sun: "#ffdcc4", sunI: 1.10, amb: "#7c7291", ambI: 0.68, fill: "#fbbf24", fillI: 0.50 },
  },
  DUSK_MIST: {
    palette: { bg: "#464059", grid: "#65705d", head: "#c8d0e8", body: "#8c6d8e", food: "#e2a89e", rock: "#54495e", border: "#c4b5fd" },
    atmosphere: { fog: 0.026, fogColor: "#464059", sun: "#c8d0e8", sunI: 0.82, amb: "#3e3352", ambI: 0.58, fill: "#e2a89e", fillI: 0.34 },
  },
  DUSK_BELL: {
    palette: { bg: "#201e33", grid: "#3f3352", head: "#fda4af", body: "#8b5cf6", food: "#fbbf24", rock: "#2a233d", border: "#a855f7" },
    atmosphere: { fog: 0.034, fogColor: "#201e33", sun: "#99a2c4", sunI: 0.62, amb: "#201e33", ambI: 0.45, fill: "#b69fe0", fillI: 0.42 },
  },
  CHRISTMAS_AURORA: {
    palette: { bg: "#0b1a1c", grid: "#20372a", head: "#f8fafc", body: "#dc2626", food: "#fbbf24", rock: "#3d4a52", border: "#22c55e" },
    atmosphere: { fog: 0.014, fogColor: "#0b1a1c", sun: "#b9f5e0", sunI: 0.90, amb: "#1d2f24", ambI: 0.62, fill: "#34d399", fillI: 0.50 },
  },
  CHRISTMAS_HEARTH: {
    palette: { bg: "#071022", grid: "#20372a", head: "#f2f7ff", body: "#dc2626", food: "#fbbf24", rock: "#3d4a52", border: "#f59e0b" },
    atmosphere: { fog: 0.018, fogColor: "#071022", sun: "#47669f", sunI: 0.55, amb: "#101c2c", ambI: 0.50, fill: "#fbbf24", fillI: 0.58 },
  },
  CHRISTMAS_GALE: {
    palette: { bg: "#1b2836", grid: "#3d4a52", head: "#f8fafc", body: "#dc2626", food: "#fbbf24", rock: "#3d4a52", border: "#f43f5e" },
    atmosphere: { fog: 0.028, fogColor: "#1b2836", sun: "#f6faff", sunI: 1.10, amb: "#1b2836", ambI: 0.62, fill: "#dbeafe", fillI: 0.50 },
  },
};

export const THEME_RIG_PROFILES = {
  CYBER: {
    info: { kind: "surge", power: 0.35, durationMs: 900 },
    warn: { kind: "scan", power: 0.65, durationMs: 1400 },
    critical: { kind: "blackout", power: 1.0, durationMs: 2200 },
  },
  GARDEN: {
    info: { kind: "bloom", power: 0.35, durationMs: 1100 },
    warn: { kind: "rain", power: 0.65, durationMs: 1600 },
    critical: { kind: "storm", power: 1.0, durationMs: 2400 },
  },
  VOLCANO: {
    info: { kind: "ember", power: 0.35, durationMs: 1000 },
    warn: { kind: "ash", power: 0.65, durationMs: 1500 },
    critical: { kind: "eruption", power: 1.0, durationMs: 2300 },
  },
  ARCTIC: {
    info: { kind: "aurora", power: 0.35, durationMs: 1200 },
    warn: { kind: "spindrift", power: 0.65, durationMs: 1700 },
    critical: { kind: "ice", power: 1.0, durationMs: 2400 },
  },
  DUSK: {
    info: { kind: "fireflies", power: 0.35, durationMs: 1300 },
    warn: { kind: "mist", power: 0.65, durationMs: 1900 },
    critical: { kind: "bell", power: 1.0, durationMs: 2600 },
  },
  CHRISTMAS: {
    info: { kind: "festiveAurora", power: 0.35, durationMs: 1100 },
    warn: { kind: "hearth", power: 0.65, durationMs: 1700 },
    critical: { kind: "gale", power: 1.0, durationMs: 2500 },
  },
};
