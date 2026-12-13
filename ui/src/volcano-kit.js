import { BAND, SAND_WIN, islandCrossing, hashCell } from "./sandbox.js";

const capacities = {
  vents: 128,
  magma: 1024,
  waters: 512,
  lanterns: 256,
  palms: 128,
  flora: 192,
  caps: 1024,
  blocks: 4096,
  windows: 1024,
  paths: 64,
  lanes: 32,
};

/**
 * Anchor API for the volcano kit and the arena volcano decor. Pools hang off
 * the object by name (vents, paths, waters, …) — the index signature keeps
 * that dynamic attachment type-visible to consumers (worm#124 signature shots
 * read `.vents` / `.paths` through it).
 * @typedef {{
 *   gen: number,
 *   reset(): void,
 *   saveTerrain(): void,
 *   restoreTerrain(): void,
 *   add(name: string, x: number, y: number, z: number, sx?: number, sy?: number, sz?: number, kind?: string, color?: number, yaw?: number, phase?: number): void,
 *   [pool: string]: any,
 * }} VolcanoAnchorApi
 */

/** Rebuilds reuse records. A cutaway changes the buildings, not the shoreline. */
export function makeVolcanoAnchors() {
  const pools = Object.keys(capacities).map((name) =>
    Object.assign(
      Array.from({ length: capacities[name] }, () => ({
        x: 0,
        y: 0,
        z: 0,
        sx: 1,
        sy: 1,
        sz: 1,
        kind: "",
        color: 0xffffff,
        yaw: 0,
        phase: 0,
      })),
      { name, n: 0, terrain: 0 },
    ),
  );
  const a = /** @type {VolcanoAnchorApi} */ ({
    gen: 0,
    reset() {
      for (let i = 0; i < pools.length; i++) pools[i].n = pools[i].terrain = 0;
      a.gen++;
    },
    saveTerrain() {
      for (let i = 0; i < pools.length; i++) pools[i].terrain = pools[i].n;
    },
    restoreTerrain() {
      for (let i = 0; i < pools.length; i++) pools[i].n = pools[i].terrain;
      a.gen++;
    },
    add(name, x, y, z, sx = 1, sy = 1, sz = 1, kind = "", color = 0xffffff, yaw = 0, phase = undefined) {
      const pool = a[name];
      if (pool.n >= pool.length) return;
      const r = pool[pool.n++];
      r.x = x;
      r.y = y;
      r.z = z;
      r.sx = sx;
      r.sy = sy;
      r.sz = sz;
      r.kind = kind;
      r.color = color;
      r.yaw = yaw;
      r.phase = phase ?? (hashCell(71, Math.round(x * 32), Math.round(z * 32)) & 65535) * 0.00009587;
    },
  });
  for (const p of pools) a[p.name] = p;
  return a;
}

const basalt = 0x221f26,
  slate = 0x35303a,
  tuff = 0x5a3b30,
  wood = 0x6b442a,
  drift = 0x4c372b;
const copper = 0x996448,
  patina = 0x376360,
  gold = 0xfbbf24,
  amber = 0xf59e0b,
  ember = 0xe86a2c;

/** Instanced sandbox scenery. Only the rig writes animated parts. */
export function createVolcanoKit(THREE, { box, dummy, scene, cx, cz, anchors: a }) {
  const hex = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
  const stone = new THREE.MeshStandardMaterial({ roughness: 0.82, flatShading: true });
  const glass = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.14, depthWrite: false });
  const color = new THREE.Color();
  function batch(geometry, material, n) {
    const m = new THREE.InstancedMesh(geometry, material, n);
    m.visible = false;
    m.count = 0;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(m);
    return m;
  }
  const masonry = batch(box, stone, 10000),
    columns = batch(hex, stone, 4096),
    ghost = batch(box, glass, 2048);
  const coast = batch(box, stone, 4096);
  const batches = [masonry, columns, ghost, coast];
  let cut = false,
    crossings = 0;
  function part(mesh, x, y, z, w, h, d, tint, yaw = 0) {
    if (cut) mesh = ghost;
    if (mesh.count >= mesh.instanceMatrix.count) return;
    dummy.position.set(x, y, z);
    dummy.scale.set(w, h, d);
    dummy.rotation.set(0, yaw, 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(mesh.count, dummy.matrix);
    mesh.setColorAt(mesh.count++, color.setHex(cut ? 0xba866c : tint));
  }
  function finish(m) {
    m.visible = m.count > 0;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
  function hide() {
    for (let i = 0; i < batches.length; i++) {
      batches[i].count = 0;
      batches[i].visible = false;
    }
    crossings = 0;
    a.reset();
  }
  function terrain(seed, x0, y0, bands, solid, overlay, strata) {
    hide();
    // Rings start at the focus so bounded effects never favor the north-west corner.
    const mid = SAND_WIN >> 1;
    for (let r = 1; r < mid - 2; r++)
      for (let k = 0; k < 8 * r; k++) {
        const u = (k % (2 * r)) - r,
          edge = Math.floor(k / (2 * r));
        const ix = mid + (edge === 0 ? u : edge === 1 ? r : edge === 2 ? -u : -r);
        const iz = mid + (edge === 0 ? -r : edge === 1 ? u : edge === 2 ? r : -u);
        const i = iz * SAND_WIN + ix,
          b = bands[i];
        if (solid[i] || overlay[i]) continue;
        const gx = x0 + ix,
          gz = y0 + iz,
          x = gx - cx,
          z = gz - cz;
        const roll = hashCell(seed ^ 0x17cf, gx, gz);
        if (b === BAND.TERRACE && roll % 8 === 0) a.add("caps", x, strata.terrace, z, 0.91, 1, 0.91);
        if (b !== BAND.WATER && b !== BAND.MAGMA) continue;
        if (b === BAND.WATER) {
          if (roll % 5 === 0) a.add("waters", x, strata.water, z, 1, 1, 1, "sea");
          if (bands[i - 1] !== b || bands[i + 1] !== b) {
            part(coast, x + (bands[i - 1] !== b ? -0.39 : 0.39), strata.water + 0.013, z, 0.08, 0.023, 0.72, 0x7ca6b4);
          }
        } else {
          const along = bands[i + 1] === b || bands[i - 1] === b;
          a.add(
            "magma",
            x,
            strata.magma + 0.018,
            z,
            along ? 0.97 : 0.36,
            0.035,
            along ? 0.36 : 0.97,
            "channel",
            roll % 3 ? ember : amber,
          );
          if (roll % 21 === 0) a.add("vents", x, 0, z, 0.32, 1, 0.32, "steam");
        }
        if (r >= mid - 5) continue;
        const axis = islandCrossing(seed, gx, gz, strata);
        if (axis) {
          const step = axis === 1 ? 1 : SAND_WIN;
          let open = true;
          for (let j = -2; j <= 2; j++) if (solid[i + j * step] || overlay[i + j * step]) open = false;
          if (!open) continue;
          crossings++;
          for (let j = -6; j <= 6; j++) {
            const t = j * 0.32,
              top = 0.42 - 0.026 * Math.abs(j);
            const px = x + (axis === 1 ? t : 0),
              pz = z + (axis === 1 ? 0 : t);
            part(
              coast,
              px,
              top - 0.085,
              pz,
              axis === 1 ? 0.31 : 0.85,
              0.17,
              axis === 1 ? 0.85 : 0.31,
              b === BAND.MAGMA ? slate : j % 2 ? wood : drift,
            );
            if (j % 3 === 0)
              for (let side = -1; side <= 1; side += 2) {
                part(
                  coast,
                  px + (axis === 1 ? 0 : side * 0.38),
                  top - 0.21,
                  pz + (axis === 1 ? side * 0.38 : 0),
                  0.11,
                  0.88,
                  0.11,
                  drift,
                );
              }
          }
          a.add("paths", x, 0.4, z, axis === 1 ? 1.4 : 0, 0, axis === 1 ? 0 : 1.4);
        } else if (b === BAND.WATER && roll % 5 === 0) {
          // Keep boats spread out. Short runs fit the little inlets between stacks.
          let clear = true;
          for (let j = 0; j < a.lanes.n; j++) {
            const lane = a.lanes[j];
            if (Math.abs(x - lane.x) < 9 && Math.abs(z - lane.z) < 9) clear = false;
          }
          if (!clear) continue;
          const step = roll & 1 ? 1 : SAND_WIN;
          let reach = 0;
          for (let j = 1; j <= 5; j++) {
            const left = i - j * step, right = i + j * step;
            if (bands[left] !== BAND.WATER || bands[right] !== BAND.WATER ||
                solid[left] || solid[right] || overlay[left] || overlay[right]) break;
            reach = j;
          }
          if (reach >= 2) a.add("lanes", x, strata.water, z, step === 1 ? reach - 1 : 0, 0, step === 1 ? 0 : reach - 1);
        }
      }
    finish(coast);
    a.saveTerrain();
  }

  function structure(s, seed) {
    const w = s.fw,
      d = s.fh,
      x = s.ax + (w - 1) / 2 - cx,
      z = s.ay + (d - 1) / 2 - cz;
    const y = s.gy,
      h = s.height * (0.71 + 0.29 * s.taper),
      top = y + h;
    const roll = hashCell(seed, s.ax, s.ay),
      f = s.facade;
    const roof = roll & 1 ? patina : 0x683f38;
    // Foundations descend through mixed-height shore cells.
    part(columns, x, y - 0.19, z, w * 1.06, 0.42, d * 1.06, basalt);
    if (f === "basalt-stack" || f === "palm-grove") {
      for (let j = 0; j < 7; j++) {
        const angle = (j * Math.PI) / 3,
          radius = j === 6 ? 0 : 0.32;
        const px = x + Math.cos(angle) * w * radius,
          pz = z + Math.sin(angle) * d * radius;
        const height = f === "palm-grove" ? 0.19 : h * (j === 6 ? 1 : 0.28 + ((roll >>> (j * 3)) & 7) * 0.083);
        part(columns, px, y + height / 2, pz, w * 0.42, height, d * 0.42, j % 3 ? slate : tuff);
        if (!cut && j % 2 === 0 && f === "basalt-stack") a.add("caps", px, y + height, pz, w * 0.29, 1, d * 0.29);
      }
      if (!cut && f === "palm-grove") {
        a.add("palms", x, y + 0.19, z, 1, h, 1);
        a.add("flora", x + 0.24, y + 0.19, z - 0.25, 1, 0.56, 1);
        a.add("flora", x - 0.25, y + 0.19, z + 0.18, 1, 0.32, 1);
      }
    } else if (f === "caldera-cone" || f === "fumarole") {
      const crater = f === "caldera-cone",
        n = crater ? 8 : 3;
      for (let j = 0; j < n; j++) {
        const t = j / n,
          width = w * (1.08 - 0.77 * t),
          px = x + t * w * 0.07,
          py = y + ((j + 0.5) * h) / n;
        part(columns, px, py, z, width, h / n + 0.02, width, j % 3 === 0 ? tuff : j % 2 ? slate : basalt, 0.24);
        if (!cut && crater) {
          const pz = z + width * 0.47;
          a.add(
            "magma",
            px + Math.sin(j) * 0.09,
            py,
            pz,
            0.17,
            h / n + 0.04,
            0.22,
            "flow",
            j < 3 ? 0x873623 : j < 6 ? ember : amber,
          );
          a.add("magma", px + width * 0.44, py, z - 0.14, 0.17, h / n + 0.06, 0.14, "flow", j < 4 ? 0x9b422a : ember);
        }
      }
      if (!cut) {
        const mouth = x + w * 0.065;
        a.add("magma", mouth, top + 0.04, z, w * 0.29, 0.06, w * 0.29, "lip", amber);
        a.add("vents", mouth, top + 0.07, z, w * 0.16, 1, w * 0.16, crater ? "crater" : "geyser");
      }
    } else if (f === "lava-arch") {
      const along = w > d,
        span = Math.max(w, d);
      for (let j = -5; j <= 5; j++) {
        const p = j * 0.087 * span,
          rise = h * Math.sqrt(1 - (j * j) / 27);
        const length = j === -5 || j === 5 ? rise + 0.32 : 0.54 + Math.abs(j) * 0.1;
        part(
          columns,
          x + (along ? p : 0),
          y + rise - length / 2,
          z + (along ? 0 : p),
          along ? 0.17 * span : 0.88,
          length,
          along ? 0.88 : 0.17 * span,
          j % 2 ? slate : basalt,
        );
      }
      part(masonry, x, top - 0.78, z, 0.04, 0.6, 0.04, copper);
      if (!cut) a.add("lanterns", x, top - 1.1, z, 0.2, 0.28, 0.2, "pendant", gold);
    } else if (f === "torch-post") {
      part(columns, x, y + h * 0.38, z, 0.3, h * 0.76, 0.3, slate);
      part(masonry, x, top, z, 0.53, 0.1, 0.53, copper);
      if (!cut) a.add("lanterns", x, top - 0.18, z, 0.23, 0.28, 0.23, "torch", gold);
    } else {
      const tower = f === "lookout" || f === "lighthouse",
        bath = f === "onsen-hut";
      const floor = tower ? top - 1.42 : y + 0.53,
        eaves = top - 0.56,
        depth = bath ? d * 0.55 : d * 0.79;
      const center = bath ? z - 0.51 : z,
        width = w * 0.76;
      if (tower) {
        part(columns, x, y + (floor - y) / 2, z, 1.26, floor - y, 1.26, slate);
        for (let j = 1; j < 4; j++) part(columns, x, y + ((floor - y) * j) / 4, z, 1.31, 0.16, 1.31, j === 2 ? copper : tuff);
      }
      for (let j = 0; j < 4; j++)
        part(
          masonry,
          x + (j & 1 ? 0.42 : -0.42) * width,
          (floor + y - 0.32) / 2,
          center + (j & 2 ? 0.42 : -0.42) * depth,
          0.14,
          floor - y + 0.32,
          0.14,
          drift,
        );
      part(masonry, x, floor, center, width + 0.33, 0.14, depth + 0.32, wood);
      const mid = (floor + eaves) / 2;
      if (cut) part(masonry, x, mid, center, width, eaves - floor, depth, wood);
      else a.add("blocks", x, mid, center, width, eaves - floor, depth, "cabin", drift);
      for (let side = -1; side <= 1; side += 2) {
        for (let j = -1; j <= 1; j++) {
          const px = x + j * width * 0.27,
            pz = center + side * (depth / 2 + 0.02);
          if (!cut)
            a.add(
              "windows",
              px,
              mid,
              pz,
              width * 0.21,
              (eaves - floor) * 0.51,
              0.05,
              ((roll >>> (j + 2 + side)) & 7) < (roll % 5) + 2 ? "lit" : "dark",
              0xffcb74,
            );
        }
        part(masonry, x + side * width * 0.51, mid, center, 0.06, 0.35, depth * 0.58, copper);
      }
      for (let j = 0; j < 5; j++) {
        const depthJ = (depth + 0.38) * (1 - 0.19 * j);
        part(masonry, x, eaves + 0.12 * j, center, width + 0.36, 0.14, depthJ, j === 4 ? copper : roof);
        if (!cut && j % 2 === 0)
          for (let side = -1; side <= 1; side += 2)
            a.add("caps", x, eaves + 0.12 * j + 0.07, center + side * depthJ * 0.44, width + 0.32, 1, (depth + 0.38) * 0.098);
      }
      if (cut) return;
      if (tower) {
        part(masonry, x, top + 0.19, z, 0.12, 0.52, 0.12, copper);
        a.add("lanterns", x, top + 0.47, z, 0.34, 0.31, 0.34, "beacon", gold);
      } else {
        part(masonry, x + 0.43, top - 0.06, center, 0.24, 0.57, 0.24, slate);
        a.add("vents", x + 0.43, top + 0.24, center, 0.22, 1, 0.22, "chimney");
        a.add("lanterns", x - width * 0.41, floor + 0.46, center + depth * 0.5 + 0.12, 0.14, 0.21, 0.14, "porch", gold);
        if (bath) {
          part(columns, x, y + 0.17, z + 0.96, 2.45, 0.36, 1.24, slate);
          part(columns, x, y + 0.36, z + 0.96, 2.14, 0.04, 1.03, 0x2a6f7a);
          a.add("waters", x, y + 0.38, z + 0.96, 1.8, 1, 0.85, "spring");
          a.add("vents", x, y + 0.38, z + 0.96, 0.5, 1, 0.5, "steam");
        } else {
          const pier = center + depth / 2 + 0.19;
          part(masonry, x, floor, pier, width + 0.31, 0.14, 0.46, wood);
          // worm#124: kind "pier" tags the harbor anchor for the signature-shot
          // collector (metadata only — no geometry/render change).
          a.add("paths", x, floor + 0.07, pier, width * 0.37, 0, 0, "pier");
        }
      }
    }
  }
  function buildings(slots, count, marks, seed) {
    a.restoreTerrain();
    masonry.count = columns.count = ghost.count = 0;
    for (let i = 0; i < count; i++) {
      cut = !!marks[i];
      structure(slots[i], seed);
    }
    cut = false;
    finish(masonry);
    finish(columns);
    finish(ghost);
  }
  function dispose() {
    for (const m of batches) {
      scene.remove(m);
      m.dispose();
    }
    hex.dispose();
    stone.dispose();
    glass.dispose();
  }
  return {
    terrain,
    buildings,
    hide,
    dispose,
    debug: () => ({ masonry: masonry.count, columns: columns.count, ghost: ghost.count, coast: coast.count, crossings }),
  };
}
