// Static island batches; the live rig owns the anchored surfaces and actors.
const PAL = {
  // Rock & terrain
  obsidian: "#141218", basalt: "#221f26", slate: "#35303a", tuff: "#5a3b30", sand: "#1b1a20",
  // Magma & warm light
  ember: "#e86a2c", amber: "#f59e0b", core: "#fde68a", gold: "#fbbf24", crust: "#4a1f1a",
  // Sea & mist
  sea: "#0c1e2a", teal: "#163847", foam: "#7ca6b4", aqua: "#2a6f7a", mist: "#9ca3af",
  // Flora & timber
  wood: "#6b442a", drift: "#4c372b", fern: "#2d5a3c", frond: "#467a4e", moss: "#7c4a2d",
};
const TAU = Math.PI * 2;
const N = (s) => parseInt(s.slice(1), 16);          // "#rrggbb" -> numeric hex
const j01 = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const phaseOf = (x, z, salt = 0) => j01(x * 0.731 + z * 1.137 + salt * 17.31) * TAU;
const heatCol = (t) => (t < 0.4 ? 0xe86a2c : t < 0.75 ? 0xf59e0b : 0xfde68a);

// Module-cached low-poly geoms (created once per page load, reused across
// decor rebuilds; decorGroup.clear() drops the meshes, these stay tiny).
let hexGeo = null, coneGeo = null;
const ensureGeo = (THREE) => {
  if (!hexGeo) {
    hexGeo = new THREE.CylinderGeometry(0.5, 0.62, 1, 6);   // hex basalt column, base at y=0
    hexGeo.translate(0, 0.5, 0);
  }
  if (!coneGeo) {
    coneGeo = new THREE.CylinderGeometry(0.06, 1, 1, 7);    // jagged islet cone, base at y=0
    coneGeo.translate(0, 0.5, 0);
  }
};

export function build(ctx) {
  const { THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;
  const va = ctx.volcanoAnchors || null;
  ensureGeo(THREE);

  const add = (pool, x, y, z, sx, sy, sz, kind, color, yaw, phase) =>
    va?.add(pool, x, y, z, sx, sy, sz, kind, color, yaw, phase);
  // blocks/windows are CENTER-y records: helpers take base-y like db() does.
  const addBlock = (x, by, z, sx, sy, sz, color, kind = "") =>
    add("blocks", x, by + sy / 2, z, sx, sy, sz, kind, N(color), 0, phaseOf(x, z));
  const addWindow = (x, by, z, sx, sy, sz, color, dark = false) =>
    add("windows", x, by + sy / 2, z, sx, sy, sz, dark ? "dark" : "", dark ? N("#241f28") : N(color), 0, phaseOf(x, z));
  const addVent = (x, y, z, sx, sy, sz, kind) => add("vents", x, y, z, sx, sy, sz, kind, 0xffffff, 0, phaseOf(x, z));
  const addLantern = (x, y, z, sx, sy, sz, kind = "") => add("lanterns", x, y, z, sx, sy, sz, kind, N(PAL.gold), 0, phaseOf(x, z));
  const addCap = (x, y, z, sx, sz) => add("caps", x, y, z, sx, 0.1, sz, "", 0xffffff, 0, 0);
  const addWater = (x, y, z, sx, sz, kind) => add("waters", x, y, z, sx, 0.06, sz, kind, 0xffffff, 0, phaseOf(x, z));
  const route = (pool, x, y, z, sx, sz) => add(pool, x, y, z, sx, 0, sz, "", 0xffffff, 0, phaseOf(x, z));

  // ---- instanced batch collectors -----------------------------------------
  // entries: [x, baseY, z, sx, sy, sz, color, yaw]
  const hexes = [], cones = [], planks = [], stones = [], foams = [];
  const glowing = new Map();
  function db(x, y, z, sx, sy, sz, color, emissive = null, intensity = 0) {
    const entry = [x, y, z, sx, sy, sz, color, 0];
    if (!emissive) return stones.push(entry);
    const key = `${emissive}:${intensity}`;
    if (!glowing.has(key)) glowing.set(key, { emissive, intensity, entries: [] });
    glowing.get(key).entries.push(entry);
  }
  const makeBatch = (geo, list, opts, centered) => {
    if (!list.length) return null;
    const mat = new THREE.MeshStandardMaterial(Object.assign({ color: "#ffffff", roughness: 0.9, metalness: 0.02 }, opts));
    decorMats.push(mat);
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    mesh.frustumCulled = false;
    for (let i = 0; i < list.length; i++) {
      const [x, y, z, sx, sy, sz, c, yaw] = list[i];
      dummy.position.set(x, centered ? y + sy / 2 : y, z);
      dummy.rotation.set(0, yaw || 0, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tmpColor.set(c));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    decorGroup.add(mesh);
    return mesh;
  };

  // 0. TWILIGHT OCEAN — banded slabs stretching to the fog line. Tops sit
  //    just under the board tile bottoms (-0.5) and above the horizon plane
  //    (-0.52); the outer band nearly matches the theme bg so the edge
  //    dissolves into fog.
  db(0, -0.565, 0, 120, 0.06, 96, PAL.teal);            // coastal slate-teal shelf
  db(0, -0.572, 0, 250, 0.06, 210, PAL.sea);            // deep twilight ocean
  db(0, -0.578, 0, 430, 0.06, 390, "#0a141c");          // far band, melts into fog/bg

  // 1. ISLAND SHELVES + WALKWAY RING — the board sits on a basalt plateau
  //    ringed by a raised walkway; outer terraces step up behind the trench.
  // Walkway ring (top 0.28), just outside the border walls.
  db(0, -0.55, -10.1, 27.8, 0.83, 2.15, PAL.slate);     // north walkway
  db(0, -0.55, 10.1, 27.8, 0.83, 2.15, PAL.slate);      // south walkway
  db(12.98, -0.55, 0, 1.86, 0.83, 18.1, PAL.slate);     // east walkway
  db(-12.98, -0.55, 0, 1.86, 0.83, 18.1, PAL.slate);    // west walkway
  // Walkway edge curbs + inset lava-glow trim strips (static dark crust;
  // the rig's magma anchors ride the trench itself).
  db(0, 0.28, -11.12, 27.8, 0.1, 0.14, PAL.basalt);
  db(0, 0.28, 11.12, 27.8, 0.1, 0.14, PAL.basalt);
  db(13.84, 0.28, 0, 0.14, 0.1, 18.1, PAL.basalt);
  db(-13.84, 0.28, 0, 0.14, 0.1, 18.1, PAL.basalt);
  // Carved stone steps down from the board edge at the 4 mid-points.
  for (const [sx, sz] of [[0, -1], [0, 1], [1, 0], [-1, 0]]) {
    const stx = sx * 11.6, stz = sz * 9.1;
    db(stx, -0.1, stz + sz * 0.3, sx ? 0.5 : 2.2, 0.24, sx ? 2.2 : 0.5, PAL.slate);
    db(stx + sx * 0.4, -0.28, stz + sz * 0.7, sx ? 0.5 : 2.6, 0.2, sx ? 2.6 : 0.5, PAL.basalt);
  }
  // Outer terrace bands (top 0.62) behind the trench, trimmed to leave the
  // village islet, cove lobe and lighthouse channel clear.
  db(0, -0.55, -15.85, 32.4, 1.17, 4.7, PAL.basalt);    // north terrace
  db(0, -0.55, 15.75, 31.6, 1.17, 4.5, PAL.basalt);     // south terrace
  db(18.15, -0.55, -2.25, 3.3, 1.17, 19.5, PAL.basalt); // east terrace
  db(-18.5, -0.55, -2.25, 3.9, 1.17, 19.5, PAL.basalt); // west terrace
  // Terrace lip highlight + rust tuff outcrops for color rhythm.
  db(0, 0.62, -18.1, 32.4, 0.08, 0.3, PAL.tuff);
  db(0, 0.62, 17.9, 31.6, 0.08, 0.3, PAL.tuff);
  db(-24.5, 0.2, -24.5, 7.5, 0.35, 3.2, PAL.tuff);      // volcano shelf outcrop
  db(23.0, 0.3, -13.6, 3.4, 0.3, 1.6, PAL.tuff);        // lighthouse stack outcrop

  // Volcano shelf (NW, top 0.2) + sea cliffs.
  db(-25.2, -0.55, -18.75, 15.6, 0.75, 16.5, PAL.sand);
  db(-32.6, -0.55, -18.75, 0.9, 1.0, 16.5, PAL.basalt); // west sea cliff
  db(-25.2, -0.55, -26.6, 15.6, 1.0, 0.9, PAL.basalt);  // south sea cliff
  db(-17.9, -0.55, -22.5, 0.8, 0.9, 7.0, PAL.basalt);   // east shoulder cliff

  // Village islet shelf (SE, top 0.25) + sea cliffs.
  db(21.3, -0.55, 12.5, 9.4, 0.8, 9.0, PAL.sand);
  db(25.7, -0.55, 12.5, 0.8, 0.95, 9.0, PAL.basalt);
  db(21.3, -0.55, 16.7, 9.4, 0.95, 0.8, PAL.basalt);

  // Cove lobe shelf (SW, top 0.25) — split by the tidal inlet.
  db(-23.2, -0.55, 13.25, 5.6, 0.8, 9.5, PAL.sand);     // west bank
  db(-17.6, -0.55, 13.25, 2.2, 0.8, 9.5, PAL.sand);     // east bank
  db(-25.7, -0.55, 13.25, 0.8, 0.95, 9.5, PAL.basalt);
  db(-23.2, -0.55, 17.7, 5.6, 0.95, 0.8, PAL.basalt);

  // Lighthouse stack islet (NE channel, top 0.3 handled by hex stack below).

  // 2. MAGMA TRENCH RING — a winding channel around the board: dark crust
  //    beds + revetment parapets drawn here; the rig's magma anchors (below)
  //    supply the breathing glow. 13 axis-aligned runs + 4 corner beds.
  const CHW = 0.85; // channel half-width
  const trenchSeg = (x0, z0, x1, z1, seed) => {
    const horiz = Math.abs(x1 - x0) >= Math.abs(z1 - z0);
    const len = (horiz ? Math.abs(x1 - x0) : Math.abs(z1 - z0)) + 1.8;
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    // Channel bed: obsidian floor cut below the walkway, sealed under the
    // horizon plane so no light leak shows through from low angles.
    db(cx, -0.55, cz, horiz ? len : CHW * 2 + 0.3, 0.39, horiz ? CHW * 2 + 0.3 : len, PAL.obsidian);
    db(cx, -0.16, cz, horiz ? len : 1.15, 0.055, horiz ? 1.15 : len, PAL.crust, PAL.ember, 0.38);
    // Revetment parapets (top 0.34) flank the channel.
    for (const s of [-1, 1]) {
      if (horiz) db(cx, -0.55, cz + s * (CHW + 0.26), len, 0.89, 0.4, PAL.slate);
      else db(cx + s * (CHW + 0.26), -0.55, cz, 0.4, 0.89, len, PAL.slate);
    }
    // Magma veins (rig pulses each with its own phase) + cooled crust rafts.
    const n = Math.max(2, Math.round(len / 2.6));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      const j = j01(seed * 13.7 + k * 7.31);
      const px = horiz ? cx + (t - 0.5) * (len - 1.6) : cx + (j - 0.5) * 0.5;
      const pz = horiz ? cz + (j - 0.5) * 0.5 : cz + (t - 0.5) * (len - 1.6);
      add("magma", px, -0.08, pz,
        horiz ? 1.4 + j * 0.9 : 0.85, 0.1, horiz ? 0.85 : 1.4 + j * 0.9,
        "", heatCol(j), 0, phaseOf(px, pz, k));
      if (j > 0.52) db(px + 0.28, -0.12, pz + 0.22, 0.62 + j * 0.5, 0.14, 0.5 + j * 0.3, PAL.crust);
      if (j < 0.2) db(px - 0.3, -0.1, pz - 0.25, 0.4, 0.1, 0.34, PAL.crust);
    }
  };
  const trenchCorner = (cx, cz, seed) => {
    db(cx, -0.55, cz, 2.5, 0.5, 2.5, PAL.obsidian);
    add("magma", cx, -0.09, cz, 1.3, 0.1, 1.3, "", heatCol(j01(seed * 3.1)), 0, phaseOf(cx, cz, seed));
    add("magma", cx + 0.5, -0.08, cz - 0.5, 0.7, 0.08, 0.7, "", 0xf59e0b, 0, phaseOf(cx + 1, cz - 1, seed));
    db(cx - 0.4, -0.12, cz + 0.4, 0.8, 0.16, 0.66, PAL.crust);
    db(cx + 0.7, -0.1, cz + 0.7, 0.5, 0.12, 0.5, PAL.crust);
    if (seed % 2) addVent(cx, 0.15, cz, 0.4, 0.3, 0.4, "steam");
  };
  // North runs (z meanders outward mid-span).
  trenchSeg(-14.6, -11.9, -6, -11.9, 1);
  trenchSeg(-6, -12.5, 6, -12.5, 2);
  trenchSeg(6, -11.9, 15.2, -11.9, 3);
  // East runs.
  trenchSeg(15.6, -12.2, 15.6, -4, 4);
  trenchSeg(14.8, -4, 14.8, 3, 5);
  trenchSeg(15.4, 3, 15.4, 6.5, 6);
  trenchSeg(15.0, 6.5, 15.0, 11.8, 7);
  // South runs.
  trenchSeg(-15.2, 11.8, -5, 11.8, 8);
  trenchSeg(-5, 12.5, 6, 12.5, 9);
  trenchSeg(6, 11.8, 14.2, 11.8, 10);
  // West runs.
  trenchSeg(-14.8, -12.3, -14.8, -3, 11);
  trenchSeg(-15.6, -3, -15.6, 5, 12);
  trenchSeg(-14.9, 5, -14.9, 12.2, 13);
  // Corner beds close the ring.
  trenchCorner(-14.95, -12.1, 1);
  trenchCorner(15.5, -12.05, 2);
  trenchCorner(14.85, 12.0, 3);
  trenchCorner(-15.0, 12.0, 4);

  // Arched obsidian footbridges crossing the trench (7 crossings).
  const bridge = (cx, cz, alongZ, seed) => {
    const span = 3.6, segs = 6;
    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs;
      const off = (t - 0.5) * span;
      const y = 0.24 + 0.62 * Math.sin(Math.PI * t);
      const dx = alongZ ? 0 : off, dz = alongZ ? off : 0;
      db(cx + dx, y - 0.13, cz + dz, alongZ ? 1.5 : 0.66, 0.15, alongZ ? 0.66 : 1.5, i % 2 ? PAL.basalt : PAL.slate);
      // Stringers under the deck.
      for (const s of [-0.62, 0.62]) {
        db(cx + dx + (alongZ ? s : 0), y - 0.24, cz + dz + (alongZ ? 0 : s),
          alongZ ? 0.12 : 0.7, 0.1, alongZ ? 0.7 : 0.12, PAL.obsidian);
      }
    }
    // Abutments + parapet posts + warm end lanterns.
    for (const s of [-1, 1]) {
      const ax = cx + (alongZ ? 0 : s * (span / 2 + 0.3)), az = cz + (alongZ ? s * (span / 2 + 0.3) : 0);
      db(ax, -0.2, az, alongZ ? 1.7 : 0.8, 0.55, alongZ ? 0.8 : 1.7, PAL.basalt);
      const px = cx + (alongZ ? 0.72 : 0) * s + (alongZ ? 0 : s * (span / 2 - 0.2));
      const pz = cz + (alongZ ? 0 : 0.72) * s + (alongZ ? s * (span / 2 - 0.2) : 0);
      db(px, 0.3, pz, 0.12, 0.5, 0.12, PAL.obsidian);
      addLantern(px, 0.92, pz, 0.2, 0.26, 0.2);
    }
    // Parapet rails.
    for (const s of [-0.72, 0.72]) {
      db(cx + (alongZ ? s : 0), 0.62, cz + (alongZ ? 0 : s), alongZ ? 0.09 : span * 0.8, 0.09, alongZ ? span * 0.8 : 0.09, PAL.obsidian);
    }
    addCap(cx, 0.9, cz, alongZ ? 1.4 : 0.6, alongZ ? 0.6 : 1.4);
    if (seed % 2) addVent(cx + (alongZ ? 1.1 : 0), 0.1, cz + (alongZ ? 0 : 1.1), 0.3, 0.25, 0.3, "steam");
  };
  bridge(2.5, -12.5, true, 1);    // north walkway <-> north terrace
  bridge(15.6, -8.5, false, 2);   // NE: walkway <-> east terrace
  bridge(14.8, -0.5, false, 3);   // east walkway <-> east terrace
  bridge(-7, 11.8, true, 4);      // south walkway <-> south terrace
  bridge(-15.6, 1.0, false, 5);   // west walkway <-> west terrace
  bridge(-14.8, -8.5, false, 6);  // NW: walkway <-> north/west terrace
  bridge(15.0, 9.2, false, 7);    // SE: walkway <-> village-landing terrace

  // 3. HOT SPRINGS, FUMAROLE FIELD & VEGETATION POCKETS
  const spring = (cx, cz, w, d, seed) => {
    // Dark basin + aqua water (static, slight emissive warmth) + stone rim.
    db(cx, 0.1, cz, w + 0.5, 0.5, d + 0.5, PAL.obsidian);
    db(cx, 0.625, cz, w, 0.055, d, PAL.aqua, PAL.aqua, 0.32);
    const rim = 10 + (seed % 3) * 2;
    for (let k = 0; k < rim; k++) {
      const ang = (k / rim) * TAU + j01(seed + k) * 0.4;
      const rx = cx + Math.cos(ang) * (w / 2 + 0.35), rz = cz + Math.sin(ang) * (d / 2 + 0.35);
      const s = 0.34 + j01(seed * 3 + k) * 0.3;
      stones.push([rx, 0.62, rz, s, s * 0.55, s * 0.85, k % 3 ? PAL.slate : "#4f5953", j01(k + seed) * TAU]);
    }
    // Water anchors (rig ripples/steam placement) + steam vents.
    addWater(cx, 0.69, cz, w - 0.3, d - 0.3, "spring");
    addWater(cx + w * 0.22, 0.69, cz - d * 0.18, w * 0.4, d * 0.4, "spring");
    addVent(cx - w * 0.2, 0.62, cz + d * 0.15, 0.4, 0.3, 0.4, seed % 2 ? "steam" : "geyser");
    addVent(cx + w * 0.25, 0.6, cz + d * 0.2, 0.34, 0.26, 0.34, "steam");
    if (seed % 2) addVent(cx, 0.66, cz - d * 0.25, 0.3, 0.4, 0.3, "steam");
    // Boardwalk planks alongside + a warm torch.
    for (let k = 0; k < 5; k++) {
      planks.push([cx - w / 2 + 0.4 + k * 0.62, 0.6, cz + d / 2 + 0.75, 0.56, 0.07, 0.9, k % 2 ? PAL.wood : PAL.drift, 0]);
    }
    torch(cx + w / 2 + 0.8, cz - d / 2 - 0.4, 0.62, 1.45, seed);
    fernCluster(cx - w / 2 - 0.9, cz - d / 2 + 0.3, 0.62, seed + 1, 3);
    fernCluster(cx + w / 2 + 0.6, cz + d / 2 + 0.9, 0.62, seed + 2, 3);
    mossCluster(cx - w / 2 - 0.5, 0.62, cz + d / 2 + 0.4, seed);
    addCap(cx, 0.64, cz + d / 2 + 0.75, w * 0.7, 0.9);
  };
  // Torch: stone/wood post; the rig draws the glowing light box at these dims.
  function torch(x, z, gy, h, seed) {
    db(x, gy, z, 0.34, 0.16, 0.34, PAL.basalt);
    db(x, gy + 0.16, z, 0.15, h - 0.3, 0.15, PAL.drift);
    db(x, gy + h - 0.14, z, 0.3, 0.08, 0.3, PAL.obsidian);
    db(x, gy + h - 0.34, z, 0.18, 0.2, 0.18, "#3a2a18");   // unlit glass housing
    addLantern(x, gy + h - 0.12, z, 0.26, 0.32, 0.26);
    if (seed % 3 === 0) addCap(x, gy + h - 0.06, z, 0.3, 0.3);
  }
  spring(11.5, -15.3, 4.4, 3.4, 1);       // north terrace pool
  spring(4.6, 15.0, 3.4, 2.6, 2);         // south terrace pool
  spring(-18.2, -0.5, 2.6, 2.2, 3);       // west terrace pocket pool

  // Geyser mound beside the west pocket pool.
  db(-19.8, 0.62, 1.8, 1.1, 0.5, 1.1, PAL.tuff);
  db(-19.8, 1.12, 1.8, 0.7, 0.35, 0.7, PAL.slate);
  db(-19.8, 1.47, 1.8, 0.34, 0.14, 0.34, PAL.obsidian);
  addVent(-19.8, 1.6, 1.8, 0.3, 0.5, 0.3, "geyser");
  addWater(-19.0, -0.47, 2.6, 2.2, 1.6, "sea");

  // Fumarole field on the east terrace: mineral mounds + steam + veins.
  const fum = [[17.4, -3.5], [18.8, -1.2], [17.2, 0.8], [18.9, 2.6], [17.6, 4.8], [19.0, 6.2]];
  fum.forEach(([fx, fz], i) => {
    const h = 0.5 + j01(i * 5.7) * 0.6;
    db(fx, 0.62, fz, 1.0 + j01(i) * 0.5, h, 0.9 + j01(i + 9) * 0.4, i % 2 ? PAL.tuff : "#6e4a38");
    db(fx, 0.62 + h, fz, 0.5, 0.16, 0.46, PAL.slate);
    db(fx, 0.62 + h + 0.16, fz, 0.26, 0.1, 0.24, PAL.obsidian);
    addVent(fx, 0.62 + h + 0.3, fz, 0.32, 0.3, 0.32, "steam");
    if (i % 2) add("magma", fx + 0.5, 0.64, fz + 0.4, 0.5, 0.07, 0.34, "", 0xe86a2c, 0, phaseOf(fx, fz, i));
    stones.push([fx - 0.7, 0.62, fz + 0.5, 0.4, 0.24, 0.36, PAL.slate, j01(i * 3) * TAU]);
  });
  mossCluster(18.1, 0.62, -2.2, 7);
  mossCluster(18.2, 0.62, 3.8, 8);

  // Ember-moss clusters (static warm glow) hugging heat sources.
  function mossCluster(x, y, z, seed) {
    const n = 2 + (seed % 2);
    for (let k = 0; k < n; k++) {
      const j = j01(seed * 7.7 + k * 3.3);
      db(x + (j - 0.5) * 0.7, y, z + (j01(seed + k * 5.1) - 0.5) * 0.7,
        0.24 + j * 0.26, 0.08, 0.2 + j * 0.2, PAL.moss, PAL.ember, 0.3);
    }
  }
  // Fern clusters: the rig draws swaying ferns from these anchors.
  function fernCluster(x, z, gy, seed, n) {
    for (let k = 0; k < n; k++) {
      const j = j01(seed * 11.3 + k * 5.9);
      const fx = x + (j - 0.5) * 1.1, fz = z + (j01(seed + k * 7.7) - 0.5) * 1.1;
      add("flora", fx, gy, fz, 0.3 + j * 0.2, 0.4 + j01(seed + k) * 0.45, 0.3 + j * 0.2, "fern", N(PAL.fern), 0, phaseOf(fx, fz, k));
    }
  }
  // Wind-bent coastal palms: soil mound drawn here, whole plant by the rig.
  function palm(x, z, gy, h, seed) {
    db(x, gy, z, 0.85, 0.24, 0.8, "#241d22");
    db(x + 0.2, gy + 0.24, z - 0.16, 0.4, 0.1, 0.36, PAL.tuff);
    add("palms", x, gy + 0.24, z, 0.5, h, 0.5, "palm", N(PAL.frond), 0, phaseOf(x, z, seed));
  }
  palm(-24.5, 9.5, 0.25, 3.4, 1); palm(-22.8, 16.6, 0.25, 3.0, 2); palm(-17.9, 16.0, 0.25, 3.8, 3);
  palm(13.9, 15.6, 0.25, 3.6, 4); palm(24.6, 15.4, 0.25, 3.2, 5); palm(19.6, 16.6, 0.25, 4.0, 6);
  palm(29.4, 11.0, 0.45, 3.0, 7); palm(20.9, -13.4, 0.62, 3.4, 8); palm(15.9, -17.6, 0.62, 3.0, 9);
  palm(6.3, 16.5, 0.62, 3.6, 10); palm(2.1, 13.8, 0.62, 2.8, 11); palm(-17.9, 3.6, 0.62, 3.2, 12);
  palm(-17.0, -4.6, 0.62, 3.8, 13); palm(-8.6, -14.9, 0.62, 3.0, 14); palm(7.6, -14.6, 0.62, 3.4, 15);
  palm(-19.6, -12.6, 0.2, 2.6, 16); palm(-30.6, -20.6, 0.2, 3.0, 17); palm(19.2, 4.3, 0.62, 2.8, 18);
  palm(-10.9, 14.3, 0.62, 3.2, 19); palm(-25.6, 11.4, 0.25, 2.9, 20); palm(12.9, -16.9, 0.62, 2.7, 21);

  // Fern belts across the island.
  fernCluster(16.2, -14.0, 0.62, 21, 4); fernCluster(19.6, -16.6, 0.62, 22, 4);
  fernCluster(5.2, 14.0, 0.62, 23, 4); fernCluster(7.8, 15.6, 0.62, 24, 3);
  fernCluster(-23.8, 11.8, 0.25, 25, 4); fernCluster(-18.4, 15.0, 0.25, 26, 4); fernCluster(-25.2, 15.4, 0.25, 27, 3);
  fernCluster(-9.2, 15.6, 0.62, 28, 4); fernCluster(-11.8, 14.8, 0.62, 29, 3);
  fernCluster(-17.3, 1.6, 0.62, 30, 4); fernCluster(-16.5, -6.4, 0.62, 31, 4);
  fernCluster(-20.8, -13.9, 0.2, 32, 4); fernCluster(-28.6, -18.6, 0.2, 33, 4);
  fernCluster(14.9, 14.0, 0.25, 34, 4); fernCluster(23.4, 13.8, 0.25, 35, 3);
  fernCluster(-6.3, -15.3, 0.62, 36, 4); fernCluster(9.9, -15.1, 0.62, 37, 4);
  fernCluster(17.3, 3.1, 0.62, 38, 3); fernCluster(-21.9, 10.2, 0.25, 39, 3);

  // 4. THE MAIN VOLCANO PEAK (NW) — asymmetric terraced cone, recessed
  //    glowing crater, braided cooling flows, ridge columns, mine cart.
  const PKX = -25, PKZ = -19;
  for (let k = 0; k < 6; k++) {
    const r = 7.5 - k * 1.02;
    const y = 0.2 + k * 1.28;
    const ox = PKX + k * 0.24, oz = PKZ - k * 0.14;      // asymmetric drift SE
    const sy = k === 5 ? 0.8 : 1.46;
    hexes.push([ox, y, oz, r * 2, sy, r * 2, k % 2 ? PAL.basalt : PAL.slate, k * 0.26]);
    // Tier-lip ember accents (rig glow) on two middle tiers.
    if (k === 2 || k === 4) {
      add("magma", ox + r * 0.7, y + sy - 0.1, oz + r * 0.55, 1.1, 0.09, 0.6, "", 0xf59e0b, 0, phaseOf(ox, oz, k));
      addCap(ox - r * 0.4, y + sy + 0.02, oz - r * 0.3, r * 0.8, r * 0.7);
    }
  }
  // Crater: recessed bowl on the top tier, rim of hex columns, glow floor.
  const crY = 0.2 + 5 * 1.28 + 0.8;                       // top tier surface
  for (let k = 0; k < 7; k++) {
    const ang = (k / 7) * TAU + 0.4;
    hexes.push([PKX + 1.2 + Math.cos(ang) * 2.3, crY - 0.1, PKZ - 0.7 + Math.sin(ang) * 2.3,
      0.85, 1.15, 0.85, k % 2 ? PAL.obsidian : PAL.basalt, ang]);
  }
  add("magma", PKX + 1.2, crY + 0.06, PKZ - 0.7, 3.0, 0.14, 3.0, "", 0xf59e0b, 0, phaseOf(PKX, PKZ, 1));
  add("magma", PKX + 0.7, crY + 0.1, PKZ - 1.2, 1.2, 0.12, 1.0, "", 0xfde68a, 0, phaseOf(PKX + 1, PKZ, 2));
  add("magma", PKX + 1.9, crY + 0.1, PKZ - 0.2, 0.9, 0.1, 1.3, "", 0xfde68a, 0, phaseOf(PKX + 2, PKZ, 3));
  addVent(PKX + 1.2, crY + 0.5, PKZ - 0.7, 2.3, 0.6, 2.3, "crater");   // sx = crater radius
  addVent(PKX + 1.2, crY + 1.1, PKZ - 0.7, 0.8, 0.8, 0.8, "steam");    // smoking summit

  // Flank breakout vent.
  addVent(PKX + 5.4, 3.6, PKZ + 3.2, 0.5, 0.35, 0.5, "crater");
  add("magma", PKX + 5.4, 3.5, PKZ + 3.2, 0.6, 0.1, 0.6, "", 0xe86a2c, 0, phaseOf(PKX + 5, PKZ + 3, 4));

  // Braided lava flows: staircase crust beds + heat-graded glow anchors.
  const flows = [
    { x: PKX + 2.2, z: PKZ + 1.6, dx: 1, dz: 0.55, seed: 11 },
    { x: PKX + 0.6, z: PKZ + 2.4, dx: 0.35, dz: 1, seed: 12 },
    { x: PKX - 1.8, z: PKZ + 1.2, dx: -0.8, dz: 0.7, seed: 13 },
  ];
  for (const f of flows) {
    let px = f.x, pz = f.z;
    for (let k = 0; k < 7; k++) {
      const y = crY - 0.6 - k * 0.85;
      if (y < 0.3) break;
      const wSeg = 1.15 - k * 0.09;
      // Crust bed step.
      db(px, y - 0.12, pz, Math.abs(f.dx) > 0.5 ? wSeg + 0.5 : wSeg, 0.16, Math.abs(f.dz) > 0.5 ? wSeg + 0.5 : wSeg, PAL.crust);
      // Glow: bright at the lip, cooling to ember down-slope.
      const heat = 1 - k / 7;
      add("magma", px, y + 0.02, pz, wSeg * 0.8, 0.1, wSeg * 0.8, "",
        heat > 0.7 ? 0xfde68a : heat > 0.4 ? 0xf59e0b : 0xe86a2c, 0, phaseOf(px, pz, f.seed + k));
      if (k % 2) db(px + 0.2, y + 0.02, pz - 0.15, wSeg * 0.5, 0.1, wSeg * 0.4, PAL.crust);
      if (k < 6) {
        // Join the terrace lips with a descending ribbon rather than floating steps.
        const dx = f.dx * 1.15, dz = f.dz * 1.15;
        db(px + dx / 2, y - 0.96, pz + dz / 2, Math.abs(dx) + 0.55, 0.88, Math.abs(dz) + 0.55, PAL.crust);
        add("magma", px + dx / 2, y - 0.015, pz + dz / 2, 0.44, 0.08, Math.hypot(dx, dz), "", heatCol(heat), Math.atan2(dx,dz), phaseOf(px,pz));
        add("magma", px + dx * 0.96, y - 0.39, pz + dz * 0.96, 0.68, 0.8, 0.68, "", heatCol(heat), 0, phaseOf(px,pz));
        px += dx; pz += dz;
      }
    }
    addVent(f.x, crY - 0.3, f.z, 0.4, 0.3, 0.4, "steam");
  }
  // Basalt ridge columns radiating down the cone.
  for (let rIdx = 0; rIdx < 3; rIdx++) {
    const ang = 0.6 + rIdx * 2.1;
    for (let k = 0; k < 6; k++) {
      const rr = 3.2 + k * 0.95;
      hexes.push([PKX + Math.cos(ang) * rr, 0.2 + Math.max(0, 2.6 - k * 0.5), PKZ + Math.sin(ang) * rr,
        0.5 + j01(rIdx * 7 + k) * 0.3, 1.6 + j01(rIdx + k * 3) * 1.4, 0.5 + j01(rIdx + k) * 0.3,
        k % 2 ? PAL.basalt : PAL.tuff, ang + j01(k) * 0.5]);
    }
  }
  // Abandoned mine cart + rail stub on the shelf (island personality).
  db(-21.5, 0.2, -14.6, 3.4, 0.08, 0.14, PAL.drift);
  db(-21.5, 0.2, -13.9, 3.4, 0.08, 0.14, PAL.drift);
  db(-21.5, 0.28, -14.25, 0.9, 0.5, 0.62, PAL.tuff);
  db(-21.9, 0.2, -14.42, 0.16, 0.16, 0.16, PAL.obsidian);
  db(-21.1, 0.2, -14.42, 0.16, 0.16, 0.16, PAL.obsidian);
  db(-21.1, 0.2, -14.08, 0.16, 0.16, 0.16, PAL.obsidian);
  db(-21.9, 0.2, -14.08, 0.16, 0.16, 0.16, PAL.obsidian);
  db(-20.2, 0.2, -14.9, 1.2, 0.4, 0.9, PAL.slate);        // spoil pile
  addCap(-21.5, 0.8, -14.25, 0.9, 0.6);

  // 5. CLIFFSIDE LIGHTHOUSE / LOOKOUT STACK (NE channel)
  const LHX = 23, LHZ = -9.5;
  hexes.push([LHX, -0.6, LHZ, 6.4, 3.6, 6.4, PAL.basalt, 0.3]);       // sea stack
  hexes.push([LHX + 2.4, -0.6, LHZ + 1.8, 2.2, 2.4, 2.2, PAL.slate, 1.1]);
  db(LHX, 2.9, LHZ, 2.0, 0.55, 2.0, PAL.slate);                       // basalt foundation
  db(LHX, 3.45, LHZ, 1.7, 0.18, 1.7, PAL.basalt);
  // Timber shaft (rig blocks: subtle tremor) + gallery + copper roof.
  addBlock(LHX, 3.63, LHZ, 1.35, 1.3, 1.35, PAL.wood);
  addBlock(LHX, 4.93, LHZ, 1.45, 0.1, 1.45, PAL.tuff);                // trim band
  addBlock(LHX, 5.03, LHZ, 1.12, 1.25, 1.12, "#5f3f28");
  addBlock(LHX, 6.28, LHZ, 1.22, 0.1, 1.22, PAL.tuff);
  addBlock(LHX, 6.38, LHZ, 0.9, 1.15, 0.9, PAL.wood);
  addBlock(LHX, 7.53, LHZ, 1.7, 0.14, 1.7, PAL.drift);                // gallery deck
  for (const [rx, rz] of [[0.78, 0], [-0.78, 0], [0, 0.78], [0, -0.78]]) {
    addBlock(LHX + rx, 7.67, LHZ + rz, rx ? 0.08 : 1.6, 0.3, rz ? 0.08 : 1.6, PAL.drift);
  }
  addBlock(LHX, 7.97, LHZ, 1.3, 0.16, 1.3, "#5a3b30");                // copper roof step
  addBlock(LHX, 8.64, LHZ, 1.05, 0.16, 0.8, "#5a3b30");
  addBlock(LHX, 8.8, LHZ, 0.12, 0.26, 0.12, PAL.tuff);               // finial
  // Lamp room + lit windows + the rotating beacon (rig).
  addBlock(LHX, 8.13, LHZ, 0.62, 0.5, 0.62, "#2c2430");
  for (const [wx, wz] of [[0.33, 0], [-0.33, 0], [0, 0.33], [0, -0.33]]) {
    addWindow(LHX + wx, 8.2, LHZ + wz, wx ? 0.06 : 0.34, 0.32, wz ? 0.06 : 0.34, PAL.gold);
  }
  addLantern(LHX, 8.38, LHZ, 0.5, 0.55, 0.5, "beacon");
  // Shaft windows with a deterministic night profile (winGrid-style).
  const shaftWins = [[4.1, 0], [4.1, 1], [5.5, 2], [5.5, 3], [6.7, 4], [6.7, 5]];
  for (const [wy, wi] of shaftWins) {
    const side = wi % 4;
    const radius = wy < 5 ? 0.69 : wy < 6 ? 0.58 : 0.47;
    const wx = side === 2 ? -radius : side === 0 ? radius : 0;
    const wz = side === 3 ? radius : side === 1 ? -radius : 0;
    const lit = ((wi * 37 + 11) % 10) < 6;
    addWindow(LHX + wx, wy, LHZ + wz, wx ? 0.07 : 0.36, 0.3, wz ? 0.07 : 0.36, lit ? PAL.amber : "#241f28", !lit);
  }
  // Access stairs on the seaward face.
  for (let k = 0; k < 5; k++) db(LHX - 1.3 - k * 0.28, 3.0 - k * 0.5, LHZ + 0.6, 0.5, 0.14, 0.7, PAL.slate);
  // Stack-base surf + a mooring bitt.
  foams.push([LHX, -0.5, LHZ, 7.4, 0.07, 7.4, PAL.foam, 0]);
  db(LHX + 2.2, 0.3, LHZ - 1.6, 0.3, 0.4, 0.3, PAL.drift);

  // 6. HARBOR PIER & STILT VILLAGE (SE islet)
  // Pier deck: x∈[20,31], z∈[9.6,11.6], top 0.45. Planks + pilings batched.
  db(25.5, 0.28, 10.6, 11.4, 0.1, 2.2, PAL.drift);        // deck substrate
  for (let k = 0; k < 22; k++) {
    planks.push([20.2 + k * 0.5, 0.38, 10.6, 0.44, 0.07, 2.1, k % 2 ? PAL.wood : PAL.drift, 0]);
  }
  for (let k = 0; k < 6; k++) {
    for (const s of [-0.95, 0.95]) {
      hexes.push([20.6 + k * 2.0, -0.6, 10.6 + s, 0.24, 1.0, 0.24, PAL.drift, 0]);  // pilings
    }
  }
  db(25.5, 0.45, 9.55, 11.4, 0.12, 0.14, PAL.drift);      // edge beams
  db(25.5, 0.45, 11.65, 11.4, 0.12, 0.14, PAL.drift);
  for (const bx of [21.5, 24.5, 27.5, 30.2]) {            // bollards
    db(bx, 0.45, 9.8, 0.2, 0.34, 0.2, PAL.obsidian);
    db(bx, 0.79, 9.8, 0.28, 0.08, 0.28, PAL.drift);
  }
  torch(22.0, 11.4, 0.45, 1.5, 1); torch(26.5, 9.8, 0.45, 1.5, 2);
  torch(29.5, 11.4, 0.45, 1.5, 3); torch(24.0, 11.4, 0.45, 1.4, 4);
  // Fish-drying racks (village craft detail).
  for (const [rx, rz] of [[18.2, 11.2], [19.6, 12.6], [17.6, 13.4]]) {
    db(rx, 0.25, rz, 0.1, 1.1, 0.1, PAL.drift);
    db(rx + 1.1, 0.25, rz, 0.1, 1.1, 0.1, PAL.drift);
    db(rx + 0.55, 1.35, rz, 1.3, 0.07, 0.09, PAL.wood);
    for (let f = 0; f < 3; f++) {
      db(rx + 0.2 + f * 0.35, 0.95, rz, 0.16, 0.4, 0.05, PAL.mist);
    }
  }
  // Crates + barrels stacked at the pier head.
  stones.push([30.4, 0.45, 10.2, 0.5, 0.42, 0.5, PAL.wood, 0.2]);
  stones.push([30.4, 0.87, 10.2, 0.4, 0.34, 0.4, PAL.drift, 0.5]);
  stones.push([29.8, 0.45, 11.1, 0.44, 0.4, 0.44, "#5f3f28", 0.9]);
  stones.push([21.0, 0.45, 10.1, 0.46, 0.4, 0.46, PAL.wood, 0.4]);
  // Village cairn + notice board.
  db(20.6, 0.25, 14.6, 0.7, 0.3, 0.7, PAL.slate);
  db(20.6, 0.55, 14.6, 0.5, 0.26, 0.5, PAL.basalt);
  db(20.6, 0.81, 14.6, 0.3, 0.22, 0.3, PAL.slate);
  db(22.8, 0.25, 10.4, 0.1, 0.9, 0.1, PAL.drift);
  db(22.8, 1.15, 10.4, 0.7, 0.4, 0.08, PAL.wood);

  // Stilt huts: rig-drawn blocks (tremor) + windows (flicker) + chimney vents.
  const stiltHut = (x, z, gy, w, d, stiltH, seed, face) => {
    const woodC = seed % 2 ? PAL.wood : "#5f3f28";
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      addBlock(x + sx * (w / 2 - 0.14), gy, z + sz * (d / 2 - 0.14), 0.2, stiltH, 0.2, PAL.drift);
    }
    for (const s of [-1, 1]) {
      addBlock(x + s * (w / 2 - 0.14), gy + stiltH * 0.45, z, 0.1, 0.1, d - 0.2, PAL.drift);
    }
    addBlock(x, gy + stiltH, z, w + 0.34, 0.16, d + 0.34, woodC);      // floor
    const wallY = gy + stiltH + 0.16;
    addBlock(x, wallY, z, w, 1.0, d, seed % 3 ? woodC : PAL.drift);    // walls
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      addBlock(x + sx * (w / 2 - 0.05), wallY, z + sz * (d / 2 - 0.05), 0.12, 1.0, 0.12, PAL.drift);
    }
    // Door on the facing side.
    const doorOff = face === 0 ? [0, d / 2 + 0.02] : face === 1 ? [0, -d / 2 - 0.02] : face === 2 ? [w / 2 + 0.02, 0] : [-w / 2 - 0.02, 0];
    addBlock(x + doorOff[0], wallY + 0.05, z + doorOff[1], face < 2 ? 0.55 : 0.08, 0.74, face < 2 ? 0.08 : 0.55, "#241a12");
    // Two windows (one usually lit — deterministic night profile).
    const side = face === 0 ? 2 : face === 1 ? 3 : face === 2 ? 1 : 0;
    for (let wi = 0; wi < 2; wi++) {
      const lit = ((seed * 31 + wi * 17) % 10) < 6;
      const s2 = side + wi;
      const wx = s2 % 4 === 2 ? w / 2 + 0.02 : s2 % 4 === 0 ? -w / 2 - 0.02 : (wi ? 0.4 : -0.4);
      const wz = s2 % 4 === 3 ? d / 2 + 0.02 : s2 % 4 === 1 ? -d / 2 - 0.02 : 0;
      addWindow(x + wx, wallY + 0.3, z + wz,
        (s2 % 4 === 2 || s2 % 4 === 0) ? 0.06 : 0.36, 0.32, (s2 % 4 === 2 || s2 % 4 === 0) ? 0.36 : 0.06,
        lit ? PAL.gold : "#241f28", !lit);
    }
    // Pitched roof: three stepped courses + ridge.
    const roofY = wallY + 1.0;
    const roofC = seed % 3 === 0 ? PAL.tuff : "#33291f";
    addBlock(x, roofY, z, w + 0.7, 0.14, d + 0.7, roofC);
    addBlock(x, roofY + 0.14, z, w * 0.64, 0.16, d + 0.5, roofC);
    addBlock(x, roofY + 0.3, z, w * 0.3, 0.12, d + 0.3, PAL.drift);
    addCap(x, roofY + 0.44, z, w * 0.7, d + 0.5);
    // Stone chimney + steam vent at its mouth.
    const chx = x + w * 0.3, chz = z - d * 0.28;
    addBlock(chx, roofY + 0.1, chz, 0.3, 0.78, 0.3, PAL.slate);
    addVent(chx, roofY + 1.0, chz, 0.26, 0.3, 0.26, "chimney");
    addCap(chx, roofY + 0.9, chz, 0.34, 0.34);
  };
  stiltHut(18.6, 13.6, 0.25, 2.2, 1.8, 0.9, 1, 3);        // village huts
  stiltHut(22.2, 15.2, 0.25, 2.0, 1.7, 0.8, 2, 1);
  stiltHut(-23.6, 14.6, 0.25, 2.0, 1.6, 0.8, 3, 2);       // cove hut
  stiltHut(27.6, 10.6, 0.45, 1.7, 1.4, 0.3, 4, 1);        // pier shed

  // Hot-spring bathhouse by the north pool: stone base (art) + timber hall
  // (rig blocks) + twin steam chimneys + private plunge pool.
  db(15.0, 0.62, -16.6, 3.8, 0.5, 3.0, PAL.slate);
  db(15.0, 1.12, -16.6, 3.4, 0.12, 2.6, PAL.basalt);
  addBlock(15.0, 1.24, -16.6, 2.9, 1.1, 2.1, PAL.wood);
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    addBlock(15.0 + sx * 1.4, 1.24, -16.6 + sz * 1.0, 0.12, 1.1, 0.12, PAL.drift);
  }
  addBlock(15.0, 1.5, -15.5, 0.6, 0.8, 0.08, "#241a12");  // door
  for (let wi = 0; wi < 3; wi++) {
    const lit = ((wi * 23 + 5) % 10) < 7;
    addWindow(14.2 + wi * 0.8, 1.62, -15.52, 0.4, 0.36, 0.06, lit ? PAL.gold : "#241f28", !lit);
  }
  addBlock(15.0, 2.34, -16.6, 3.6, 0.16, 2.8, "#33291f");
  addBlock(15.0, 2.5, -16.6, 2.4, 0.18, 2.2, "#33291f");
  addBlock(15.0, 2.68, -16.6, 1.2, 0.14, 1.4, PAL.drift);
  addCap(15.0, 2.84, -16.6, 2.6, 2.0);
  for (const s of [-1, 1]) {
    addBlock(15.0 + s * 1.1, 2.5, -17.4, 0.3, 0.85, 0.3, PAL.slate);
    addVent(15.0 + s * 1.1, 3.45, -17.4, 0.26, 0.3, 0.26, "chimney");
  }
  // Plunge pool + deck.
  db(17.4, 0.62, -15.2, 1.6, 0.42, 1.3, PAL.obsidian);
  db(17.4, 1.045, -15.2, 1.3, 0.08, 1.0, PAL.aqua, PAL.aqua, 0.3);
  addWater(17.4, 1.135, -15.2, 1.3, 1.0, "spring");
  addVent(17.4, 1.1, -15.2, 0.3, 0.25, 0.3, "steam");
  for (let k = 0; k < 4; k++) planks.push([16.6 + k * 0.5, 0.62, -14.6, 0.44, 0.07, 0.8, PAL.wood, 0]);
  torch(16.9, -17.8, 0.62, 1.5, 5);
  addLantern(13.4, 1.9, -15.4, 0.22, 0.28, 0.22);

  // Moored lantern skiffs beside the pier.
  const skiff = (x, z, yaw) => {
    db(x, -0.44, z, 1.9, 0.3, 0.74, PAL.drift);
    db(x, -0.14, z, 1.7, 0.1, 0.6, PAL.wood);
    db(x - 0.7, -0.04, z, 0.1, 0.5, 0.1, PAL.drift);
    addLantern(x - 0.7, 0.56, z, 0.18, 0.22, 0.18);
    foams.push([x, -0.5, z, 2.4, 0.05, 1.1, PAL.foam, yaw]);
  };
  skiff(28.6, 13.4, 0.3);
  skiff(28.0, 7.2, -0.2);
  // Harbor buoys with warm lights.
  for (const [bx, bz] of [[24.5, 19.5], [17.6, -9.0]]) {
    db(bx, -0.5, bz, 0.3, 0.5, 0.3, PAL.tuff);
    db(bx, 0.0, bz, 0.2, 0.3, 0.2, PAL.obsidian);
    addLantern(bx, 0.42, bz, 0.16, 0.2, 0.16);
  }

  // 7. LAVA-TUBE SEA ARCH & HIDDEN COVE (SW)
  // Tidal inlet between the cove banks (rig water + ripples).
  db(-19.9, -0.55, 13.4, 2.6, 0.62, 9.4, "#12303c", "#12303c", 0.12);
  addWater(-19.9, 0.08, 13.4, 2.6, 9.4, "sea");
  addWater(-19.9, 0.08, 16.5, 2.2, 3.0, "sea");
  // The arch: two jagged basalt legs + a stepped obsidian span.
  hexes.push([-21.6, -0.5, 12.6, 1.7, 4.4, 1.9, PAL.basalt, 0.4]);
  hexes.push([-18.2, -0.5, 12.6, 1.5, 4.0, 1.7, PAL.slate, 1.2]);
  db(-21.6, 3.9, 12.6, 1.5, 0.4, 1.7, PAL.obsidian);
  db(-21.2, 4.3, 12.6, 1.3, 0.4, 1.5, PAL.basalt);
  db(-20.5, 4.7, 12.6, 1.2, 0.4, 1.3, PAL.obsidian);
  db(-19.6, 4.95, 12.6, 1.2, 0.4, 1.2, PAL.basalt);
  db(-18.7, 4.7, 12.6, 1.1, 0.4, 1.2, PAL.obsidian);
  db(-18.4, 4.1, 12.6, 1.15, 0.6, 1.3, PAL.obsidian);
  db(-18.2, 3.5, 12.6, 1.3, 0.6, 1.5, PAL.basalt);
  // Hanging amber lantern under the span (rig light).
  db(-19.9, 4.27, 12.6, 0.06, 0.6, 0.06, PAL.drift);
  addLantern(-19.9, 4.15, 12.6, 0.24, 0.3, 0.24);
  addCap(-19.9, 5.3, 12.6, 2.6, 1.2);
  // Tide pools + black-sand beach + driftwood + organ pipes.
  const tide = [[-23.8, 10.2, 1.6, 1.2], [-17.4, 16.2, 1.4, 1.0], [-24.8, 16.0, 1.2, 1.0]];
  for (const [tx, tz, tw, td] of tide) {
    db(tx, 0.25, tz, tw, 0.1, td, PAL.aqua, PAL.aqua, 0.25);
    addWater(tx, 0.36, tz, tw, td, "sea");
    stones.push([tx + tw / 2 + 0.2, 0.25, tz, 0.4, 0.22, 0.36, PAL.slate, j01(tx) * TAU]);
  }
  db(-22.5, 0.25, 9.2, 3.4, 0.06, 1.4, "#24222a");        // black-sand beach strip
  for (let k = 0; k < 6; k++) {
    const j = j01(k * 3.3);
    stones.push([-25.4 + j * 1.4, 0.25, 12.0 + j01(k) * 4.5, 0.5 + j * 0.5, 0.3 + j * 0.3, 0.4 + j * 0.4,
      k % 2 ? PAL.drift : "#3a2f28", j * TAU]);            // driftwood chunks
  }
  for (let k = 0; k < 7; k++) {
    hexes.push([-24.9 + k * 0.42, 0.25, 17.0 - (k % 3) * 0.3, 0.34, 1.6 + j01(k * 7) * 1.8, 0.34,
      k % 2 ? PAL.basalt : PAL.slate, j01(k) * 0.6]);      // basalt organ pipes
  }
  // Stone idol with ember eyes (hidden-cove personality).
  db(-24.2, 0.25, 15.9, 0.7, 0.5, 0.6, PAL.slate);
  db(-24.2, 0.75, 15.9, 0.5, 0.7, 0.45, PAL.basalt);
  db(-24.2, 1.45, 15.9, 0.62, 0.34, 0.5, PAL.slate);
  db(-24.34, 1.55, 15.66, 0.1, 0.1, 0.06, PAL.obsidian, PAL.ember, 0.9);
  db(-24.06, 1.55, 15.66, 0.1, 0.1, 0.06, PAL.obsidian, PAL.ember, 0.9);
  add("magma", -24.2, 0.28, 15.9, 0.9, 0.06, 0.8, "", 0xe86a2c, 0, phaseOf(-24, 16, 5));
  addVent(-24.2, 1.2, 15.4, 0.24, 0.2, 0.24, "steam");
  fernCluster(-22.2, 16.8, 0.25, 41, 3);
  mossCluster(-23.0, 0.25, 12.6, 11);

  // 8. BASALT CAVE & EMBER GATE (S terrace + N walkway)
  // Cliff with a damp cave mouth; ember glow inside (rig magma anchor).
  db(-8.0, 0.62, 16.0, 7.0, 1.9, 1.9, PAL.basalt);
  db(-8.0, 2.52, 16.0, 6.2, 0.3, 1.5, PAL.slate);
  db(-8.0, 0.62, 15.0, 2.2, 1.3, 0.5, "#0a080c");         // cave mouth
  db(-8.0, 0.62, 14.85, 2.6, 0.24, 0.4, PAL.obsidian);    // mouth lintel
  add("magma", -8.0, 0.75, 15.1, 1.4, 0.5, 0.3, "", 0x8a2f16, 0, phaseOf(-8, 15, 6));
  addVent(-8.0, 2.0, 14.9, 0.4, 0.35, 0.3, "steam");
  torch(-9.6, 14.4, 0.62, 1.5, 6);
  db(-6.4, 0.62, 14.5, 0.8, 0.5, 0.7, PAL.slate);         // shrine stone stack
  db(-6.4, 1.12, 14.5, 0.55, 0.4, 0.5, PAL.basalt);
  db(-6.4, 1.52, 14.5, 0.34, 0.26, 0.34, PAL.slate);
  addWindow(-6.4, 1.56, 14.3, 0.16, 0.16, 0.05, PAL.gold);
  fernCluster(-9.8, 15.4, 0.62, 42, 3);
  addCap(-8.0, 2.84, 16.0, 6.0, 1.4);
  // Hex columns flanking the cave cliff.
  for (let k = 0; k < 5; k++) {
    hexes.push([-11.2 + k * 0.5, 0.62, 15.4 + (k % 2) * 0.4, 0.4, 1.2 + j01(k * 3) * 1.2, 0.4, PAL.basalt, k * 0.4]);
  }
  // Ember gate: obsidian monoliths flanking the north walkway approach.
  for (const s of [-1, 1]) {
    const gx = s * 1.9;
    db(gx, 0.28, -10.1, 0.55, 2.7, 0.45, PAL.obsidian);
    db(gx + s * 0.1, 2.98, -10.1, 0.4, 0.35, 0.34, PAL.basalt);
    add("magma", gx - s * 0.29, 1.4, -10.1, 0.06, 1.6, 0.3, "", 0xe86a2c, 0, phaseOf(gx, -10, 7));
    addLantern(gx + s * 0.36, 1.7, -10.1, 0.18, 0.24, 0.18);
    addCap(gx, 3.34, -10.1, 0.4, 0.34);
  }

  // 9. FAR HORIZON RING — sea stacks, smoking islets, lantern silhouettes,
  //    and an archipelago band so zoom-out feels genuinely endless.
  const stacks = [
    [34, -28, 1.6], [41, 12, 2.0], [-38, -30, 1.8], [-45, 18, 1.4], [12, -42, 2.2],
    [-16, -48, 1.6], [48, -8, 1.9], [30, 34, 1.3], [-34, 36, 1.5], [55, 26, 2.1],
    [-56, -12, 1.7], [24, 48, 1.5], [-8, 55, 1.8],
  ];
  stacks.forEach(([sx, sz, w], i) => {
    const h = 4.5 + j01(i * 7.3) * 5.0;
    hexes.push([sx, -0.55, sz, w * 2, h, w * 2, i % 2 ? "#10141c" : "#0e1219", j01(i) * TAU]);
    foams.push([sx, -0.5, sz, w * 2.9, 0.06, w * 2.9, PAL.foam, 0]);
    if (i % 4 === 1) {  // far coastal lantern silhouettes
      db(sx, -0.55 + h, sz, 0.5, 0.22, 0.5, "#10141c");
      addLantern(sx, -0.3 + h, sz, 0.18, 0.22, 0.18);
    }
  });
  const islets = [
    [-70, -55, 7.0, 11.0], [62, -48, 5.5, 8.0], [85, 20, 6.0, 9.5],
    [-60, 62, 5.0, 7.0], [40, 78, 7.5, 12.0],
  ];
  islets.forEach(([ix, iz, r, h], i) => {
    cones.push([ix, -0.55, iz, r * 2, h, r * 2, i % 2 ? "#0d1118" : "#10151d", j01(i * 3) * TAU]);
    foams.push([ix, -0.5, iz, r * 2.6, 0.06, r * 2.6, "#5d8494", 0]);
    if (i === 0 || i === 4) {  // two smoking islets with faint crater glow
      add("magma", ix, -0.55 + h - 0.4, iz, r * 0.7, 0.3, r * 0.7, "", 0x8a2f16, 0, phaseOf(ix, iz, i));
      addVent(ix, -0.55 + h + 0.3, iz, r * 0.4, 0.5, r * 0.4, "steam");
    }
    if (i === 1) addLantern(ix + r * 0.4, -0.55 + h * 0.6, iz, 0.16, 0.2, 0.16);
  });
  // Archipelago silhouette band at the fog line.
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * TAU + 0.42;
    const r = 92 + j01(i * 5.1) * 38;
    hexes.push([Math.cos(ang) * r, -0.55, Math.sin(ang) * r,
      5 + j01(i * 3.7) * 5, 1.5 + j01(i * 9.1) * 1.8, 4 + j01(i * 2.3) * 4,
      "#0a0e14", j01(i) * TAU]);
  }

  // 10. SURFACE CRAFT PASS — basalt column clusters on terrace lips and
  //     shelf edges, surf foam, ash-cap anchors, boulders.
  // Hex column clusters hugging the terrace/walkway edges.
  const colSpots = [
    [-13.0, -13.2], [-9.5, -13.6], [-3.0, -13.4], [4.5, -13.7], [9.0, -13.3], [13.5, -13.5],
    [-12.0, 13.3], [-4.0, 13.6], [1.5, 13.4], [8.5, 13.7], [12.5, 13.3],
    [16.9, -10.5], [16.8, -5.5], [16.9, 5.5], [-17.0, -10.0], [-17.2, 4.5], [-16.9, -6.0],
  ];
  colSpots.forEach(([cx, cz], i) => {
    const n = 3 + (i % 3);
    for (let k = 0; k < n; k++) {
      const j = j01(i * 11.3 + k * 5.7);
      hexes.push([cx + (j - 0.5) * 1.6, 0.62, cz + (j01(i + k * 3.1) - 0.5) * 1.2,
        0.3 + j * 0.34, 0.7 + j01(i * 3 + k) * 1.7, 0.3 + j * 0.3,
        (i + k) % 3 ? PAL.basalt : PAL.slate, j * TAU]);
    }
  });
  // Shelf-edge boulders + driftwood.
  for (let k = 0; k < 16; k++) {
    const j = j01(k * 13.7);
    const spots = [[-31.5 + j * 12, -25.8], [17.5 + j * 7, 16.2], [-25.0 + j * 6, 17.2], [24.8, -11.5 + j * 4]];
    const [bx, bz] = spots[k % spots.length];
    stones.push([bx, bz < -10 ? 0.2 : 0.25, bz, 0.4 + j * 0.5, 0.26 + j * 0.3, 0.36 + j * 0.4,
      k % 2 ? PAL.basalt : PAL.slate, j * TAU]);
  }
  // Surf foam along the island's seaward shelves.
  const foamEdges = [
    [17.5, 17.1, 2.0], [20.0, 17.1, 2.0], [22.5, 17.1, 2.0], [25.0, 17.1, 1.6],
    [-23.0, 18.1, 2.2], [-20.8, 18.1, 1.6], [-26.1, 12.0, 1.6], [-26.1, 15.5, 1.6],
    [-33.0, -14.0, 2.2], [-33.0, -18.0, 2.2], [-33.0, -22.0, 2.0], [-25.0, -27.0, 2.2], [-21.0, -27.0, 2.0],
    [26.1, 10.5, 1.8], [26.1, 14.0, 1.8],
  ];
  for (const [fx, fz, fw] of foamEdges) {
    foams.push([fx, -0.5, fz, fw, 0.06, 0.7, j01(fx + fz) > 0.5 ? PAL.foam : "#8fb6c2", 0]);
  }
  // Ash/snow cap anchors (rig eases volcanoAshCaps over these): terrace
  // lips, rooflines, ledges, bridge decks.
  addCap(0, 0.66, -17.9, 30.0, 0.5);
  addCap(0, 0.66, 17.7, 29.0, 0.5);
  addCap(18.0, 0.66, -2.0, 0.5, 18.0);
  addCap(-18.3, 0.66, -2.0, 0.5, 18.0);
  addCap(-25.0, 0.24, -11.2, 12.0, 0.6);
  addCap(21.0, 0.29, 16.4, 8.0, 0.6);
  addCap(-23.0, 0.29, 8.9, 4.0, 0.6);
  addCap(23.0, 3.0, -9.5, 2.0, 2.0);
  addCap(2.5, 0.92, -12.5, 1.4, 1.4);
  addCap(14.8, 0.92, -0.5, 1.4, 1.4);
  addCap(-15.6, 0.92, 1.0, 1.4, 1.4);
  addCap(-7.0, 0.92, 11.8, 1.4, 1.4);

  // 11. WATERS, PATHS & LANES — rig navigation surfaces.
  // Harbor + coastal sea zones (rig ripples/boats; y just above the swell).
  addWater(24.0, -0.47, 14.0, 16.0, 12.0, "sea");
  addWater(29.5, -0.47, 6.0, 11.0, 9.0, "sea");
  addWater(18.5, -0.47, 20.5, 10.0, 7.0, "sea");
  addWater(-20.0, -0.47, 21.5, 12.0, 8.0, "sea");
  addWater(-26.5, -0.47, 6.0, 9.0, 10.0, "sea");
  addWater(0.0, -0.47, 21.0, 26.0, 7.0, "sea");
  addWater(-2.0, -0.47, -17.5, 22.0, 6.0, "sea");
  addWater(18.0, -0.47, -9.0, 5.0, 16.0, "sea");
  addWater(-24.0, -0.47, -14.0, 12.0, 9.0, "sea");
  addWater(30.0, -0.47, -2.0, 10.0, 12.0, "sea");

  // Islander strolling routes (flat surfaces only — never mid-arch).
  route("paths", 0, 0.29, -10.1, 10.5, 0);      // north walkway (through the ember gate)
  route("paths", 0, 0.29, 10.1, 10.5, 0);       // south walkway
  route("paths", 12.98, 0.29, 0, 0, 7.5);       // east walkway
  route("paths", -12.98, 0.29, 0, 0, 7.5);      // west walkway
  route("paths", 21.0, 0.27, 13.6, 4.0, 1.6);   // village lane
  // worm#124: kind "pier" tags the harbor anchor for the signature-shot
  // collector (metadata only — the rig reads paths by index, kind untouched).
  add("paths", 24.5, 0.47, 10.6, 2.0, 0, 0, "pier", 0xffffff, 0, phaseOf(24.5, 10.6)); // pier promenade
  route("paths", 18.6, 0.27, 16.0, 2.6, 0);     // village beach path
  route("paths", -21.6, 0.27, 13.0, 2.4, 2.0);  // cove path
  route("paths", -19.6, 0.22, -13.0, 2.6, 1.6); // caldera overlook (volcano shelf)
  route("paths", 18.0, 0.64, 2.4, 0, 3.0);      // fumarole terrace path
  route("paths", 13.4, 0.64, -15.4, 2.0, 0);    // bathhouse path
  route("paths", 4.6, 0.64, 13.4, 1.8, 0);      // south spring path
  route("paths", -8.0, 0.64, 14.2, 2.0, 0);     // cave path

  // Boat lanes (y = water surface; sx/sz are signed half-travel offsets).
  route("lanes", 23.5, -0.47, 0.5, 0, 5.1);    // lighthouse channel
  route("lanes", 31.0, -0.47, 17.6, 3.6, 2.5);  // harbor approach
  route("lanes", 0.0, -0.47, 22.0, 14.0, 0);    // south coast cruise
  route("lanes", -23.5, -0.47, -1.0, 0, 7.0);  // west coast run
  route("lanes", -20.0, -0.47, 22.0, 4.0, 3.0); // cove approach
  route("lanes", -4.0, -0.47, -21.0, 10.0, 0);  // north shore run
  route("lanes", 24.0, -0.47, -18.5, 3.5, 0);   // stack south pass

  // 12. BUILD INSTANCED BATCHES (one draw call each).
  makeBatch(hexGeo, hexes, { roughness: 0.94, metalness: 0.02, flatShading: true }, false);
  makeBatch(coneGeo, cones, { roughness: 0.95, metalness: 0.02, flatShading: true }, false);
  for (const { emissive, intensity, entries } of glowing.values()) {
    makeBatch(box, entries, { emissive, emissiveIntensity: intensity }, true);
  }
  makeBatch(box, planks, { roughness: 0.88, metalness: 0.02 }, true);
  makeBatch(box, stones, { roughness: 0.95, metalness: 0.03 }, true);
  makeBatch(box, foams, { roughness: 0.6, metalness: 0, emissive: PAL.foam, emissiveIntensity: 0.1 }, true);
}