// Reusable soft celestial billboards for theme skies (worm#382).
//
// Lesson from decor/dusk-sky.js: suns and moons read as *distant* when they
// are soft radial-gradient discs with a wide halo sitting on the sky
// backdrop, not solid geometry floating in the scene. This module is the
// lightweight, theme-agnostic variant of that pattern: two camera-facing
// sprites (sun + moon) that any rig can place on its own celestial arc each
// frame. Themes with a full atmospheric dome (DUSK) keep their shader sky;
// themes without one (ARCTIC) get clean celestials without the dome cost.
//
// Allocation-free per frame: setSun/setMoon only mutate pre-built sprite
// transforms and material state. Texture bake needs a DOM; without one the
// factory returns null and materials fall back to untextured soft quads.

const CELESTIAL_TEX_SIZE = 128;

// Soft-disc + halo gradient stops: [offset, alpha]. A crisp bright core
// ("sun") or a gentler pool ("moon") fading to a wide zero-alpha halo.
const CELESTIAL_STOPS = Object.freeze({
  sun: [[0, 1], [0.11, 0.96], [0.16, 0.78], [0.34, 0.3], [0.62, 0.07], [1, 0]],
  moon: [[0, 0.95], [0.14, 0.88], [0.2, 0.62], [0.42, 0.16], [0.7, 0.03], [1, 0]],
});

/**
 * Bake a white soft-disc + halo texture (tint it via material color).
 * @param {any} THREE
 * @param {"sun"|"moon"} kind
 * @returns {any|null} CanvasTexture, or null without a DOM / CanvasTexture
 */
export function makeCelestialTexture(THREE, kind) {
  if (!THREE || typeof document === "undefined" || typeof THREE.CanvasTexture !== "function") return null;
  const canvas = document.createElement("canvas");
  canvas.width = CELESTIAL_TEX_SIZE;
  canvas.height = CELESTIAL_TEX_SIZE;
  const c = canvas.getContext("2d");
  if (!c) return null;
  const h = CELESTIAL_TEX_SIZE / 2;
  const stops = CELESTIAL_STOPS[kind] || CELESTIAL_STOPS.sun;
  const g = c.createRadialGradient(h, h, 0, h, h, h - 1);
  for (const [offset, alpha] of stops) {
    g.addColorStop(offset, `rgba(255,255,255,${alpha})`);
  }
  c.fillStyle = g;
  c.fillRect(0, 0, CELESTIAL_TEX_SIZE, CELESTIAL_TEX_SIZE);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Sun + moon soft-disc billboards for a theme's sky backdrop.
 * @param {any} THREE
 * @returns {{
 *   group: any,
 *   sun: any,
 *   moon: any,
 *   setSun: (x: number, y: number, z: number, color: any, scale: number, alpha: number) => void,
 *   setMoon: (x: number, y: number, z: number, color: any, scale: number, alpha: number) => void,
 *   hide: () => void,
 *   dispose: () => void,
 * }|null} null when the runtime lacks Sprite/Group support (headless tests,
 *   exotic runtimes) — callers must treat the layer as optional.
 */
export function createSkyCelestials(THREE) {
  if (!THREE || typeof THREE.Sprite !== "function" || typeof THREE.SpriteMaterial !== "function"
    || typeof THREE.Group !== "function") return null;
  const textures = [makeCelestialTexture(THREE, "sun"), makeCelestialTexture(THREE, "moon")];
  function makeBody(tex) {
    const mat = new THREE.SpriteMaterial({
      map: tex || undefined,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      ...(THREE.AdditiveBlending != null ? { blending: THREE.AdditiveBlending } : {}),
    });
    const sprite = new THREE.Sprite(mat);
    sprite.visible = false;
    return sprite;
  }
  const sun = makeBody(textures[0]);
  const moon = makeBody(textures[1]);
  const group = new THREE.Group();
  group.name = "sky-celestials";
  group.add(sun);
  group.add(moon);

  function place(sprite, x, y, z, color, scale, alpha) {
    sprite.position.set(x, y, z);
    sprite.scale.set(scale, scale, 1);
    sprite.material.color.set(color);
    sprite.material.opacity = alpha;
    sprite.visible = alpha > 0.004;
  }

  return {
    group,
    sun,
    moon,
    setSun: (x, y, z, color, scale, alpha) => place(sun, x, y, z, color, scale, alpha),
    setMoon: (x, y, z, color, scale, alpha) => place(moon, x, y, z, color, scale, alpha),
    hide() {
      sun.visible = false;
      moon.visible = false;
    },
    dispose() {
      for (const tex of textures) if (tex && tex.dispose) tex.dispose();
      if (sun.material.dispose) sun.material.dispose();
      if (moon.material.dispose) moon.material.dispose();
    },
  };
}