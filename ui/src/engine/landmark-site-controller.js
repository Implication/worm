// Shared landmark-site anchor cache, camera ray-box cutaway, and zero-alloc frame state.
// Replaces duplicated per-theme anchor/cutaway/frameState blocks in renderer.js.

/**
 * Fast allocation-free segment-vs-AABB intersection test (slab method, clamped to [0.04, 0.96]).
 * @param {number} ox @param {number} oy @param {number} oz
 * @param {number} dx @param {number} dy @param {number} dz
 * @param {number} minX @param {number} minY @param {number} minZ
 * @param {number} maxX @param {number} maxY @param {number} maxZ
 * @returns {boolean}
 */
export function rayHitsBox(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ) {
  let tmin = 0.04, tmax = 0.96;
  if (Math.abs(dx) < 1e-6) {
    if (ox < minX || ox > maxX) return false;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ox) * inv, t2 = (maxX - ox) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }
  if (Math.abs(dy) < 1e-6) {
    if (oy < minY || oy > maxY) return false;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - oy) * inv, t2 = (maxY - oy) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }
  if (Math.abs(dz) < 1e-6) {
    if (oz < minZ || oz > maxZ) return false;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - oz) * inv, t2 = (maxZ - oz) * inv;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }
  return true;
}

/**
 * @param {{
 *   theme: string,
 *   archMatches: (arch: any) => boolean,
 *   findSite: (args: { theme: string, seed: number, arch: any }) => any,
 *   footprint?: { hw: number, hh: number },
 *   height?: number,
 *   worldBounds?: (mode: "arena"|"sandbox", anchor: any, cx: number, cz: number) => { x0: number, y0: number, z0: number, x1: number, y1: number, z1: number },
 *   allowArena?: boolean,
 *   initialExtra?: Record<string, any>,
 * }} spec
 */
export function createLandmarkSiteController(spec) {
  let cache = { theme: "", seed: NaN, arch: null, site: null };
  /** @type {any} */
  const state = { anchor: null, cut: false, ...(spec.initialExtra || {}) };

  function anchorFor(game) {
    const seed = game.seed | 0;
    if (cache.theme !== game.env.theme || cache.seed !== seed || cache.arch !== game.arch) {
      cache = {
        theme: game.env.theme,
        seed,
        arch: game.arch,
        site: spec.findSite({ theme: game.env.theme, seed, arch: game.arch }),
      };
    }
    return cache.site;
  }

  /**
   * @param {{ cutawayEnabled: boolean, game: any, camera: any, cx: number, cz: number, mode?: "arena"|"sandbox", anchor?: any }} args
   */
  function cutawayFor({ cutawayEnabled, game, camera, cx, cz, mode = "sandbox", anchor }) {
    if (!cutawayEnabled || !game.worm.length) return false;
    if (!spec.allowArena && !game.sandbox) return false;

    if (mode === "sandbox" && anchor && spec.footprint) {
      const { hw, hh } = spec.footprint;
      for (const s of game.worm) {
        if (Math.abs(s.x - anchor.x) <= hw + 1 && Math.abs(s.y - anchor.y) <= hh + 1) return true;
      }
    }

    const ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
    const headS = game.worm[0];
    const dx0 = (headS.x - cx) - ox, dy0 = 0.45 - oy, dz0 = (headS.y - cz) - oz;

    if (spec.worldBounds) {
      const b = spec.worldBounds(mode, anchor, cx, cz);
      return rayHitsBox(ox, oy, oz, dx0, dy0, dz0, b.x0, b.y0, b.z0, b.x1, b.y1, b.z1);
    }
    const { hw, hh } = spec.footprint;
    const wx = anchor.x - cx, wz = anchor.y - cz;
    return rayHitsBox(ox, oy, oz, dx0, dy0, dz0,
      wx - hw, anchor.gy, wz - hh, wx + hw, anchor.gy + spec.height, wz + hh);
  }

  function frameState({ cutawayEnabled, game, camera, cx, cz, storyInWindow, onActive = null, onReset = null }) {
    state.anchor = null;
    state.cut = false;
    if (onReset) onReset(state);

    if (game.env.theme !== spec.theme || !spec.archMatches(game.arch)) return state;
    if (!spec.allowArena && !game.sandbox) return state;

    if (game.sandbox) {
      const anch = anchorFor(game);
      if (!anch || !storyInWindow(anch.x, anch.y)) return state;
      state.anchor = anch;
      state.cut = cutawayFor({ cutawayEnabled, game, camera, cx, cz, mode: "sandbox", anchor: anch });
      if (onActive) onActive(state, "sandbox", anch);
    } else if (spec.allowArena) {
      state.cut = cutawayFor({ cutawayEnabled, game, camera, cx, cz, mode: "arena", anchor: null });
      if (onActive) onActive(state, "arena", null);
    }
    return state;
  }

  return { anchorFor, cutawayFor, frameState, state };
}
