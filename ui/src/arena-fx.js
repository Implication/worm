// Pure visual effect helpers for arena fruit buffs (rainbow prism, solar gold,
// cryo frost, neon scanline, turbo afterburner, magnet halo, and theme-palette
// morphing). Consumed by both 3D renderer.js and 2D game.js.

import { THEME_PALETTES, FRUIT_EFFECTS } from "./data.js";

export const POWERUP_FRUIT_POOL = Object.freeze([
  "berry", "star", "gem", "iceCrystal", "datacore", "sunstone", "cherry", "amberFig", "gift",
]);

const POWERUP_SPECS = {
  speed:     { color: "#38bdf8", accent: "#f472b6", glyph: "⚡", beacon: "diamond", spinSpeed: 0.008, pulseMode: "tilt" },
  slow:      { color: "#7dd3fc", accent: "#e0f2fe", glyph: "❄", beacon: "crystal", spinSpeed: 0.002, pulseMode: "breathe" },
  overclock: { color: "#22d3ee", accent: "#f472b6", glyph: "◈", beacon: "wirebox", spinSpeed: 0.005, pulseMode: "scan" },
  magnet:    { color: "#c084fc", accent: "#fde047", glyph: "◎", beacon: "orb",     spinSpeed: 0.004, pulseMode: "wave" },
  score:     { color: "#fbbf24", accent: "#fef08a", glyph: "☀", beacon: "crystal", spinSpeed: 0.004, pulseMode: "breathe" },
  palette:   { color: "#fb7185", accent: "#34d399", glyph: "◐", beacon: "orb",     spinSpeed: 0.004, pulseMode: "morph" },
  shrink:    { color: "#34d399", accent: "#fb7185", glyph: "◐", beacon: "orb",     spinSpeed: 0.004, pulseMode: "morph" },
  grow:      { color: "#fb923c", accent: "#fde047", glyph: "+", beacon: "diamond", spinSpeed: 0.003, pulseMode: "rise" },
  mystery:   { color: "#f472b6", accent: "#38bdf8", glyph: "✦", beacon: "crystal", spinSpeed: 0.006, pulseMode: "rainbow" },
};

/**
 * Distinct per-power-up visual descriptor for 3D beacons and 2D glyphs.
 * @param {string} shape
 * @param {number} ts
 */
export function powerupFruitVisual(shape, ts = 0) {
  const eff = FRUIT_EFFECTS[shape];
  if (!eff) return null;
  const spec = POWERUP_SPECS[eff.kind] || POWERUP_SPECS.score;
  const isRainbow = eff.wormFx === "rainbow" || spec.pulseMode === "rainbow";
  const isMorph = spec.pulseMode === "morph";
  let color = spec.color;
  let accent = spec.accent;
  if (isRainbow) {
    const hue = (ts * 0.0004) % 1;
    color = hslToHex(hue, 0.95, 0.62);
    accent = hslToHex((hue + 0.33) % 1, 0.95, 0.68);
  } else if (isMorph) {
    const flip = Math.sin(ts * 0.005) > 0;
    color = flip ? spec.color : spec.accent;
    accent = flip ? spec.accent : spec.color;
  }
  return {
    kind: eff.kind,
    label: eff.label,
    color,
    accent,
    glyph: eff.wormFx === "rainbow" ? "✦" : spec.glyph,
    beacon: spec.beacon,
    spinSpeed: spec.spinSpeed,
    pulseMode: spec.pulseMode,
  };
}

function hslToHex(h, s, l) {
  const hue = ((h % 1) + 1) % 1;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue * 6) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  const sector = Math.floor(hue * 6);
  if (sector === 0) { r = c; g = x; }
  else if (sector === 1) { r = x; g = c; }
  else if (sector === 2) { g = c; b = x; }
  else if (sector === 3) { g = x; b = c; }
  else if (sector === 4) { r = x; b = c; }
  else { r = c; b = x; }
  const toHex = (v) => Math.max(0, Math.min(255, Math.round((v + m) * 255))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Return the active visual worm effect descriptor, or null when expired/absent.
 * @param {any} arena
 * @param {number} tick
 */
export function activeWormFx(arena, tick) {
  if (!arena || !arena.wormFx || !arena.wormFx.kind) return null;
  if (tick >= arena.wormFx.until) return null;
  const remaining = Math.max(0, arena.wormFx.until - tick);
  const total = Math.max(1, arena.wormFx.duration || 12);
  return {
    kind: arena.wormFx.kind,
    label: arena.wormFx.label || "",
    remaining,
    progress: Math.min(1, remaining / total),
    paletteTheme: arena.wormFx.paletteTheme || null,
    sparkColor: arena.wormFx.sparkColor || null,
    auraColor: arena.wormFx.auraColor || null,
  };
}

/**
 * Compute per-segment visual overrides (hex color, emissive boost, scale pulse)
 * for an active fruit worm effect. Pure & allocation-light.
 * @param {ReturnType<typeof activeWormFx>} fx
 * @param {number} segIndex
 * @param {number} segCount
 * @param {number} ts
 * @param {string} baseHeadHex
 * @param {string} baseBodyHex
 */
export function wormFxSegmentStyle(fx, segIndex, segCount, ts, baseHeadHex, baseBodyHex) {
  if (!fx) return null;
  const isHead = segIndex === 0;
  const t = segIndex / Math.max(1, segCount - 1);
  const wave = Math.sin(ts * 0.01 - segIndex * 0.65);

  if (fx.kind === "rainbow") {
    const hue = (ts * 0.00035 - segIndex * 0.075) % 1;
    return {
      color: hslToHex(hue, 0.92, isHead ? 0.64 : 0.56),
      emissiveBoost: 0.75 + 0.25 * wave,
      scaleMul: 1 + 0.07 * Math.sin(ts * 0.012 - segIndex * 0.5),
    };
  }
  if (fx.kind === "gold") {
    const pulse = 0.5 + 0.5 * wave;
    return {
      color: isHead ? "#fef08a" : (pulse > 0.5 ? "#fbbf24" : "#f59e0b"),
      emissiveBoost: 0.85 + 0.35 * pulse,
      scaleMul: 1 + 0.05 * wave,
    };
  }
  if (fx.kind === "frost") {
    const shimmer = 0.5 + 0.5 * Math.sin(ts * 0.007 - segIndex * 0.9);
    return {
      color: isHead ? "#e0f2fe" : (shimmer > 0.55 ? "#7dd3fc" : "#38bdf8"),
      emissiveBoost: 0.65 + 0.3 * shimmer,
      scaleMul: 1.02 + 0.03 * shimmer,
    };
  }
  if (fx.kind === "neon") {
    // Traveling holographic scanline pulse down the worm's body.
    const scan = Math.sin(ts * 0.014 - segIndex * 1.1);
    return {
      color: isHead ? "#67e8f9" : (scan > 0.35 ? "#f472b6" : "#22d3ee"),
      emissiveBoost: 0.9 + 0.45 * Math.max(0, scan),
      scaleMul: 1 + (scan > 0.55 ? 0.1 : 0),
    };
  }
  if (fx.kind === "turbo") {
    const hue = 0.52 + 0.35 * t; // electric cyan head -> hot magenta/orange tail
    return {
      color: isHead ? "#38bdf8" : hslToHex(hue, 0.95, 0.58),
      emissiveBoost: 0.85,
      scaleMul: isHead ? 1.08 : 0.96 + 0.08 * Math.max(0, wave),
    };
  }
  if (fx.kind === "magnet") {
    const pulse = 0.5 + 0.5 * Math.sin(ts * 0.011 - segIndex * 0.45);
    return {
      color: isHead ? "#fde047" : (pulse > 0.5 ? "#c084fc" : "#a855f7"),
      emissiveBoost: 0.75 + 0.3 * pulse,
      scaleMul: 1 + 0.06 * pulse,
    };
  }
  if (fx.kind === "ember") {
    const pulse = 0.5 + 0.5 * Math.sin(ts * 0.009 - segIndex * 0.7);
    return {
      color: isHead ? "#fdba74" : (pulse > 0.45 ? "#fb923c" : "#ea580c"),
      emissiveBoost: 0.7 + 0.35 * pulse,
      scaleMul: 1.04 + 0.06 * pulse,
    };
  }
  if (fx.kind === "palette" && fx.paletteTheme && THEME_PALETTES[fx.paletteTheme]) {
    const pal = THEME_PALETTES[fx.paletteTheme];
    return {
      color: isHead ? pal.head : pal.body,
      emissiveBoost: 0.55 + 0.2 * wave,
      scaleMul: 1 + 0.04 * wave,
    };
  }
  return {
    color: isHead ? baseHeadHex : baseBodyHex,
    emissiveBoost: 0.3,
    scaleMul: 1,
  };
}
