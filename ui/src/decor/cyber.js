// Neon-Shinjuku layout shared by the CYBER decor builder and the city-life rig.
export const CITY = {
  // Chords nudged off the tower faces so the guide girders under the
  // trains clear tower[-13.5,-19], tower[14.5,-16] and tower[-20.5,-9.5].
  trackA: { y: 4.3, z: -17.35, x0: -27, x1: 27 },  // far monorail, runs x
  trackB: { y: 3.5, x: -19.2, z0: -21, z1: 21 },   // side monorail, runs z
};
export const cityFlicker = [];          // {m, base, sp, ph} billboard materials
export const cityHazards = [];          // {m, base, sp, ph} amber hazard strobes
export const cityState = { beaconMat: null };  // pulsing antenna-tip material
// EERIE dead-ables: static emissive sign/band/glyph materials (no per-frame
// writer) that the broken-grid pass kills under brokenCity weather and
// restores to their build-time emissiveIntensity on weather change. Deduped
// by material — dmat() can share one material across several panels.
/** @type {{ m: any, base: number, ph: number, grid?: { mode: number, t: number } }[]} */
export const cityDead = [];
const cityDeadSeen = new Set();
function regDead(mesh, ei) {
  const m = mesh.material;
  if (cityDeadSeen.has(m)) return;
  cityDeadSeen.add(m);
  cityDead.push({ m, base: ei, ph: 0.7 + cityDead.length * 1.61 });
}
// Per-instance color snapshots of every window InstancedMesh, for the EERIE
// broken-city rig (src/rigs/cyber.js reads it via citylife.js). Base colors
// are copied at build time so the rig can flicker/drop/surge windows in
// eerie mode and restore the EXACT baseline when the weather changes away —
// no persistent visual state. `gen` bumps on every decor rebuild so the rig
// discards stale mesh references. Visual only.
/** @type {{ gen: number, meshes: { mesh: any, base: Float32Array, count: number, grid?: { n: number, mode: Uint8Array, t: Float32Array } }[] }} */
export const cityWindows = { gen: 0, meshes: [] };
// Instanced city blocks the CYBER hurricane rig can shake when a mini
// tornado passes close by (Dusk: tornadoes going THROUGH buildings "which
// doesn't make sense to see"). Filled by build() below; the rig reads it
// live and springs every shaken block back to its exact base transform when
// it deactivates, so nothing is ever left mid-wobble. Visual only.
// kind: 0 = low-rise instanced draw (blockMesh), 1 = far-ring draw (ring2Mesh),
// 2 = individual db() mesh group (towers + far silhouette blocks; `parts`
// move together, `base` holds each part's rest position). Facade wear and
// windows stay static during a shake — sub-decimeter jitter, invisible at
// skyline distance.
// c = the block's own base color, reused to tint reaction dust.
/** @type {{ gen: number, list: any[], meshBlock: any, meshRing2: any }} */
export const cityBlocks = { gen: 0, list: [], meshBlock: null, meshRing2: null };
// Town snow cover (SNOW/SNOWSTORM): one instanced mesh of caps over every
// CYBER rooftop plus thin blankets over the streets, built from the same
// cityBlocks coordinates + road list. `cover` (0..1) is eased by citylife.js
// from WEATHER_REGISTRY.snowCover — light dusting in SNOW, heavy white
// blanket in SNOWSTORM — and the mesh renders at count 0 when cover hits 0,
// so switching weather away leaves no trace. `gen` bumps per decor rebuild.
/** @type {{ gen: number, mesh: any, mat: any, caps: { x: number, y: number, z: number, sx: number, sz: number }[], cover: number }} */
export const citySnow = { gen: 0, mesh: null, mat: null, caps: [], cover: 0 };
// worm#173 (I1) east worksite: staged CYBER construction art (two offset
// cores, an incomplete span the crane hoists across the gap). Populated by
// build() below from ctx.worksStage (1..3; default 3). `components` carries
// stable IDs + world coords/full sizes/base-vs-center Y; `anchors` carries
// the hook/pickup/bridge-seat/crown points I3 will animate against. Scenery
// only — nothing here feeds worm collision/sensor/path/scoring/hazard.
/** @type {{ built: boolean, stage: number, components: any[], anchors: any, meshes: any[], art: any }} */
export const cityWorks = { built: false, stage: 3, components: [], anchors: {}, meshes: [], art: null };

export function build(ctx) {
  const { db, THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;
  cityFlicker.length = 0;
  cityHazards.length = 0;
  cityState.beaconMat = null;
  cityDead.length = 0;
  cityDeadSeen.clear();
  cityWindows.gen++;
  cityWindows.meshes.length = 0;
  cityBlocks.gen++;
  cityBlocks.list.length = 0;
  cityBlocks.meshBlock = null;
  cityBlocks.meshRing2 = null;
  citySnow.gen++;
  citySnow.mesh = null;
  citySnow.mat = null;
  citySnow.caps.length = 0;
  citySnow.cover = 0;
  cityWorks.built = false;
  cityWorks.stage = 3;
  cityWorks.components.length = 0;
  cityWorks.anchors = {};
  cityWorks.meshes.length = 0;
  cityWorks.art = null;
  const CY = "#22d3ee", PK = "#ec4899", IN = "#6366f1";
  const DARK = "#151d36", DARKER = "#0e1530", ROAD = "#0d142c";

  // Far silhouette ring: dark blocks with sparse lit windows so the
  // city reads as endless instead of seven lonely towers. Deterministic
  // index jitter keeps rebuilds from shimmering.
  const wins = [];
  // Per-building night profile: each building picks a lit-window ratio
  // from {almost-dark, sparse, half, mostly-lit, all-nighter} so the
  // skyline reads as midnight — some rooms awake, most not.
  const fracOf = (seed) => [0.1, 0.2, 0.35, 0.55, 0.8][(seed * 7 + 3) % 5];
  const winGrid = (x, z, w, h, nx, nz, seed, pal, fracMul = 1, out = wins) => {
    const cols = Math.max(1, Math.floor((w - 0.3) / 0.45));
    const rows = Math.max(1, Math.floor((h - 0.4) / 0.6));
    const wide = Math.abs(nx) >= Math.abs(nz);
    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
      if (((c * 73 + r * 151 + seed * 397) % 997) / 997 >= fracOf(seed) * fracMul) continue;
      const lat = (c - (cols - 1) / 2) * 0.42;
      const wy = -0.1 + r * 0.6;
      const col = pal[(c + r + seed) % pal.length];
      out.push(wide
        ? [x + nx * (w / 2 + 0.05), wy, z + lat, col]
        : [x + lat, wy, z + nz * (w / 2 + 0.05), col]);
    }
  };
  // ---- Building wear pass: the Flats' run-down language bleeding into the
  // new districts so no block reads as a perfect box at zoom-out range.
  // Patched facade panels, exposed roof frames, scaffolds, roof clutter and
  // stepped tops land deterministically by index. Collected into ONE
  // instanced draw (bwear); the animated/static emissive bits (hazard tips,
  // graffiti tags) ride db() like the other landmark accents.
  const bwear = [];  // [x, yBase, z, sx, sy, sz, color]
  const BW = (x, y, z, sx, sy, sz, c) => bwear.push([x, y, z, sx, sy, sz, c]);
  const PATCH_C = ["#1a2340", "#0a1024", "#232c4e", "#7c5a1e", "#155e75"];
  const facePatches = (x, z, w, h, nx, nz, seed, n = 3) => {
    const wide = Math.abs(nx) >= Math.abs(nz);
    const fx = x + nx * (w / 2 + 0.04), fz = z + nz * (w / 2 + 0.04);
    for (let k = 0; k < n; k++) {
      const lat = (((seed * 37 + k * 53) % 97) / 97 - 0.5) * w * 0.66;
      const py = 0.4 + (((seed * 17 + k * 29) % 89) / 89) * Math.max(0.5, h - 1.6);
      const pw = 0.4 + ((seed + k) % 3) * 0.22;
      const ph2 = 0.32 + ((seed + k) % 2) * 0.24;
      BW(fx + (wide ? 0 : lat), py, fz + (wide ? lat : 0),
        wide ? 0.07 : pw, ph2, wide ? pw : 0.07, PATCH_C[(seed + k) % PATCH_C.length]);
    }
  };
  const roofClutter = (x, z, w, h, seed) => {
    const y = -0.5 + h;
    BW(x - w * 0.18, y, z + w * 0.16, 0.4, 0.34, 0.4, "#2a3352");   // water tank
    BW(x + w * 0.22, y, z - w * 0.18, 0.26, 0.2, 0.24, "#39415f");  // AC box
    if (seed % 2) BW(x + w * 0.08, y + 0.2, z + w * 0.24, 0.06, 0.66, 0.06, "#232c4e");
  };
  const roofFrame = (x, z, w, h, nx, nz) => {
    const y = -0.5 + h;
    const wide = Math.abs(nx) >= Math.abs(nz);
    for (const s of [-1, 1]) BW(x + (wide ? 0 : s * w * 0.3), y, z + (wide ? s * w * 0.3 : 0), 0.1, 1.05, 0.1, "#232c4e");
    BW(x, y + 1.05, z, wide ? 0.08 : w * 0.68, 0.08, wide ? w * 0.68 : 0.08, "#232c4e");
  };
  const scaffold = (x, z, w, h, nx, nz) => {
    const fx = x + nx * (w / 2 + 0.2), fz = z + nz * (w / 2 + 0.2);
    const wide = Math.abs(nx) >= Math.abs(nz);
    const sh = Math.min(4.5, h * 0.72);
    for (const s of [-1, 1]) BW(fx + (wide ? 0 : s * w * 0.36), -0.5, fz + (wide ? s * w * 0.36 : 0), 0.07, sh, 0.07, "#232c4e");
    for (const ry of [0.4, 0.78]) BW(fx, -0.5 + sh * ry, fz, wide ? 0.06 : w * 0.82, 0.05, wide ? w * 0.82 : 0.06, "#2a3352");
  };
  const steppedTop = (x, z, w, h, seed) => {
    BW(x + (seed % 2 ? 0.34 : -0.34), -0.5 + h, z + (seed % 3 === 1 ? 0.3 : -0.3),
      w * 0.5, 0.7 + (seed % 3) * 0.35, w * 0.5, seed % 2 ? "#0a1024" : DARKER);
  };
  const hazardTip = (x, z, w, h, seed) => {
    // Unique emissive intensity per seed keeps each strobe on its own
    // material (the dmat cache keys on it) so phases never sync.
    const ei = 2.4 + seed * 0.03;
    const t = db(x + w * 0.3, -0.5 + h + 0.02, z - w * 0.25, 0.13, 0.13, 0.13, "#f59e0b", "#f59e0b", ei);
    cityHazards.push({ m: t.material, base: ei, sp: 0.003 + (seed % 5) * 0.0004, ph: seed * 1.7 });
    return t;
  };
  const graffitiTag = (x, z, w, h, nx, nz, seed) => {
    const wide = Math.abs(nx) >= Math.abs(nz);
    const fx = x + nx * (w / 2 + 0.05), fz = z + nz * (w / 2 + 0.05);
    const c = seed % 3 === 0 ? CY : seed % 3 === 1 ? PK : "#f59e0b";
    return db(fx + (wide ? 0 : 0.28), 1.0 + (seed % 3) * 0.9, fz + (wide ? 0.28 : 0),
      wide ? 0.06 : 0.5, 0.26, wide ? 0.5 : 0.06, c, c, 1.02 + (seed % 4) * 0.04);
  };
  for (let i = 0; i < 20; i++) {
    const ang = (i / 20) * Math.PI * 2 + 0.13;
    const r = 25 + ((i * 37) % 8);
    const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
    const w = 2 + ((i * 13) % 5) * 0.55;
    let h = 5.5 + ((i * 29) % 9);
    if (z < -10 && h < 10) h = 10 + ((i * 23) % 6);  // north-arc boost fills the top band
    const bcFar = i % 2 ? DARKER : "#111a38";
    const parts = [db(x, -0.5, z, w, h, w, bcFar)];
    if (h > 11) {  // mast + beacon on the tallest
      parts.push(db(x, -0.5 + h, z, 0.16, 1.1, 0.16, DARKER));
      parts.push(db(x, -0.5 + h + 1.1, z, 0.22, 0.22, 0.22, PK, PK, 2.0));
    }
    const len = Math.hypot(x, z) || 1;
    const nx = -x / len, nz = -z / len;
    // Wear pass — which imperfections land on each block is decided
    // deterministically by index; amber windows tie the far skyline to the
    // Flats' hazard vocabulary on every fifth block.
    if (i % 4 === 1) steppedTop(x, z, w, h, i);
    if (i % 3 === 0) facePatches(x, z, w, h, nx, nz, i, 3);
    if (i % 5 === 2) roofFrame(x, z, w, h, nx, nz);
    if (i % 4 === 2) roofClutter(x, z, w, h, i);
    if (i % 6 === 3) scaffold(x, z, w, h, nx, nz);
    if (i % 5 === 4) { const g = graffitiTag(x, z, w, h, nx, nz, i); if (g) parts.push(g); }
    if (i % 7 === 5 && h > 9) { const hz = hazardTip(x, z, w, h, i); if (hz) parts.push(hz); }
    winGrid(x, z, w, h, nx, nz, i, i % 5 === 0 ? ["#f59e0b", "#fbbf24", IN] : [CY, PK, IN, "#9be7ff"]);
    // Hurricane-rig reaction entry (see cityBlocks doc at top).
    cityBlocks.list.push({ x, z, w, h, kind: 2, c: bcFar, parts,
      base: parts.map((m) => [m.position.x, m.position.y, m.position.z]) });
  }
  // Density pass — mid-ground low-rise clusters fill the ring between
  // the board and the towers (the empty "white space" Dusk flagged),
  // and a second, darker skyline ring layers the sky so the city reads
  // as endless. One instanced draw each; windows join the shared
  // winMesh above. Entries are [x, z, w, h].
  const lowries = [
    [-15.3, -4.8, 2.0, 2.6], [-16.6, -0.8, 2.2, 3.0], [-14.8, 4.4, 1.8, 2.2],
    [-16.4, 7.6, 2.0, 2.6], [-19.3, -5.8, 1.9, 2.4], [-15.6, -8.6, 1.8, 2.4],
    [-4.8, -15.2, 2.0, 2.8], [-1.8, -18.2, 2.2, 3.2], [1.8, -14.2, 1.7, 2.2],
    [-7.8, -13.4, 1.6, 2.0], [8.8, -14.5, 1.9, 2.6], [11.2, -18.5, 2.1, 3.0],
    [13.4, -5.2, 1.9, 2.4], [13.8, 2.2, 1.7, 2.0], [14.2, 7.8, 1.9, 2.2],
    [18.9, -4.2, 2.0, 2.8], [18.9, 2.8, 1.8, 2.2],
    [2.8, 10.2, 1.7, 1.8], [7.5, 10.4, 1.9, 2.2], [11.2, 10.8, 1.8, 1.9],
    [5.2, 14.6, 2.0, 2.4], [12.4, 14.6, 1.8, 2.0],
  ];
  for (let i = 0; i < lowries.length; i++) {
    const [x, z, w, h] = lowries[i];
    const len = Math.hypot(x, z) || 1;
    winGrid(x, z, w, h, -x / len, -z / len, i + 50, [CY, PK, IN, "#9be7ff"]);
  }
  /** @type {[number, number, number, number, string][]} */
  const ring2 = [];
  for (let i = 0; i < 18; i++) {
    const ang = (i / 18) * Math.PI * 2 + 0.31;
    const r = 33 + ((i * 29) % 8);
    const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
    const w = 2.6 + ((i * 17) % 5) * 0.5;
    const h = z < -10 ? 9 + ((i * 31) % 8) : 6 + ((i * 31) % 7);
    ring2.push([x, z, w, h, i % 2 ? "#0c142e" : "#0f1838"]);
    if (i % 6 === 2) db(x, -0.5 + h, z, 0.22, 0.22, 0.22, PK, PK, 2.0);
    const len = Math.hypot(x, z) || 1;
    const nx = -x / len, nz = -z / len;
    if (i % 5 === 1) steppedTop(x, z, w, h, i + 1);
    if (i % 4 === 2) roofClutter(x, z, w, h, i);
    if (i % 7 === 3) facePatches(x, z, w, h, nx, nz, i + 70, 2);
    winGrid(x, z, w, h, nx, nz, i + 100, [IN, "#9be7ff"], 0.5);
  }
  // Mid-ring towers join the window mesh too — hoisted so their grids
  // are collected before winMesh is built.
  const towers = [[-16, -14, 2.4, 9], [-20.5, -9.5, 2, 6], [-13.5, -19, 2.8, 12], [-22, -17, 2.2, 8], [14.5, -16, 2, 7], [-17, 11.5, 2.4, 5], [16, 11.5, 2, 4.5], [-8, -19.5, 2.2, 7.5], [18.5, -13, 2, 6], [-21, 3.5, 2.4, 5.5]];
  for (let i = 0; i < towers.length; i++) {
    const [x, z, w, h] = towers[i];
    const len = Math.hypot(x, z) || 1;
    winGrid(x, z, w, h, -x / len, -z / len, i + 200, [CY, "#9be7ff", PK]);
  }
  if (wins.length) {
    const winMat = new THREE.MeshBasicMaterial({ fog: false });
    decorMats.push(winMat);
    const winMesh = new THREE.InstancedMesh(box, winMat, wins.length);
    winMesh.frustumCulled = false;
    wins.forEach(([wx, wy, wz, c], i2) => {
      dummy.position.set(wx, wy, wz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(0.16);
      dummy.updateMatrix();
      winMesh.setMatrixAt(i2, dummy.matrix);
      winMesh.setColorAt(i2, tmpColor.set(c));
    });
    decorGroup.add(winMesh);
    // EERIE broken-city rig: snapshot the baseline instance colors so the
    // flicker treatment can spring back to EXACTLY these on weather change.
    const base = new Float32Array(wins.length * 3);
    if (winMesh.instanceColor) base.set(winMesh.instanceColor.array);
    cityWindows.meshes.push({ mesh: winMesh, base, count: wins.length });
  }

  // Low-rise clusters and the far ring render as two instanced draws;
  // instance colors carry the dark-block variation (white base mats).
  const blockMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0.02, fog: false });
  decorMats.push(blockMat);
  const blockMesh = new THREE.InstancedMesh(box, blockMat, lowries.length);
  blockMesh.frustumCulled = false;
  lowries.forEach(([x, z, w, h], i4) => {
    const bc = i4 % 3 === 0 ? DARKER : i4 % 3 === 1 ? DARK : "#111a38";
    dummy.position.set(x, -0.5 + h / 2, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(w, h, w * 0.9);
    dummy.updateMatrix();
    blockMesh.setMatrixAt(i4, dummy.matrix);
    blockMesh.setColorAt(i4, tmpColor.set(bc));
    // Hurricane-rig reaction entry (see cityBlocks doc at top). Base
    // transform mirrors the setMatrixAt write above exactly.
    cityBlocks.list.push({ x, z, w, h, kind: 0, idx: i4, c: bc,
      bx: x, by: -0.5 + h / 2, bz: z, sx: w, sy: h, sz: w * 0.9 });
  });
  decorGroup.add(blockMesh);
  cityBlocks.meshBlock = blockMesh;

  const ring2Mat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, metalness: 0.02, fog: false });
  decorMats.push(ring2Mat);
  const ring2Mesh = new THREE.InstancedMesh(box, ring2Mat, ring2.length);
  ring2Mesh.frustumCulled = false;
  ring2.forEach(([x, z, w, h, c], i4) => {
    dummy.position.set(x, -0.5 + h / 2, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(w, h, w);
    dummy.updateMatrix();
    ring2Mesh.setMatrixAt(i4, dummy.matrix);
    ring2Mesh.setColorAt(i4, tmpColor.set(c));
    // Hurricane-rig reaction entry (see cityBlocks doc at top).
    cityBlocks.list.push({ x, z, w, h, kind: 1, idx: i4, c,
      bx: x, by: -0.5 + h / 2, bz: z, sx: w, sy: h, sz: w });
  });
  decorGroup.add(ring2Mesh);
  cityBlocks.meshRing2 = ring2Mesh;

  // Holo-signs on three low-rise roofs. The flickering one carries a
  // unique dmat intensity so it never shares a material with a band.
  /** @type {[number, number, number, string, number, boolean][]} */
  const holoSigns = [[-16.6, -0.8, 3.0, CY, 1.75, true], [8.8, -14.5, 2.6, PK, 1.9, false], [7.5, 10.4, 2.2, IN, 1.7, false]];
  for (const [rx, rz, rh, c, ei, flick] of holoSigns) {
    const panel = db(rx, -0.5 + rh, rz, 0.9, 0.5, 0.12, c, c, ei);
    if (flick) cityFlicker.push({ m: panel.material, base: ei, sp: 0.0052, ph: 2.9 });
    else regDead(panel, ei);
  }

  // Far-district ad screens: mid-height emissive panels standing in the
  // far-ring gaps so the upper band of the frame reads as city, not open
  // gradient. Tops may clip at extreme pan states — skyline class, fine.
  /** @type {[number, number, string, number, boolean][]} */
  const adScreens = [[-8, -19, CY, 2.05, true], [2.5, -23.5, PK, 1.85, false], [12, -21, IN, 1.95, false]];
  for (const [ax, az, c, ei, flick] of adScreens) {
    db(ax - 0.9, -0.5, az, 0.18, 1.5, 0.18, DARK);
    db(ax + 0.9, -0.5, az, 0.18, 1.5, 0.18, DARK);
    const panel = db(ax, 1.0, az, 2.6, 1.4, 0.14, c, c, ei);
    if (flick) cityFlicker.push({ m: panel.material, base: ei, sp: 0.0046, ph: 4.2 });
    else regDead(panel, ei);
    regDead(db(ax, 1.35, az + 0.09, 1.7, 0.34, 0.06, "#f8fafc", "#f8fafc", 1.9), 1.9);
  }

  // Mid ring: the original seven towers plus three new blocks closing
  // the gaps, upgraded with rooftop gear and captured beacon material.
  // Billboard towers stay polished; the quiet ones take the wear pass.
  for (let ti = 0; ti < towers.length; ti++) {
    const [x, z, w, h] = towers[ti];
    const bandCY = db(x, -0.5 + h * 0.38, z, w + 0.08, 0.12, w + 0.08, CY, CY, 1.5);
    const bandPK = db(x, -0.5 + h * 0.68, z, w + 0.08, 0.12, w + 0.08, PK, PK, 1.5);
    regDead(bandCY, 1.5); regDead(bandPK, 1.5);
    const parts = [
      db(x, -0.5, z, w, h, w, DARK),
      bandCY,
      bandPK,
    ];
    const tip = db(x, -0.5 + h + 0.3, z, 0.3, 0.6, 0.3, PK, PK, 2.2);
    cityState.beaconMat = tip.material;
    parts.push(tip);
    parts.push(db(x + w * 0.22, -0.5 + h, z - w * 0.2, 0.5, 0.34, 0.5, "#1c2542"));
    const len = Math.hypot(x, z) || 1;
    const nx = -x / len, nz = -z / len;
    if (ti === 6 || ti === 7) facePatches(x, z, w, h, nx, nz, ti + 11, 2);
    if (ti === 5 || ti === 8) scaffold(x, z, w, h, nx, nz);
    // Hurricane-rig reaction entry (see cityBlocks doc at top).
    cityBlocks.list.push({ x, z, w, h, kind: 2, c: DARK, parts,
      base: parts.map((m) => [m.position.x, m.position.y, m.position.z]) });
  }

  // All building wear collected above renders as one instanced draw.
  if (bwear.length) {
    const bwearMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.88, metalness: 0.02, fog: false });
    decorMats.push(bwearMat);
    const bwearMesh = new THREE.InstancedMesh(box, bwearMat, bwear.length);
    bwearMesh.frustumCulled = false;
    bwear.forEach(([wx, wy, wz, sx, sy, sz, c], iBW) => {
      dummy.position.set(wx, wy + sy / 2, wz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      bwearMesh.setMatrixAt(iBW, dummy.matrix);
      bwearMesh.setColorAt(iBW, tmpColor.set(c));
    });
    decorGroup.add(bwearMesh);
  }

  // Neon billboards on the faces that look over the board; the first
  // two flicker (rare cut-outs included) via the city-life loop. The
  // flickering panels carry unique emissive intensities so their
  // dmat cache keys never share a material with the tower bands.
  /** @type {[number, number, number, string, number, boolean][]} */
  const signs = [[0, 2.2, 5.4, CY, 1.55, true], [1, 1.6, 3.9, PK, 1.6, true], [2, 3.0, 6.5, IN, 1.3, false], [4, 1.8, 4.2, CY, 1.35, false], [9, 1.4, 3.6, PK, 1.4, false]];
  for (const [ti, yb, ph, c, ei, flick] of signs) {
    const [x, z, w] = towers[ti];
    const len = Math.hypot(x, z) || 1;
    const nx = -x / len, nz = -z / len;
    const px = x + nx * (w / 2 + 0.1), pz = z + nz * (w / 2 + 0.1);
    const wide = Math.abs(nx) >= Math.abs(nz);
    const panel = db(px, yb, pz, wide ? 0.14 : 1.15, ph, wide ? 1.15 : 0.14, c, c, ei);
    if (flick) cityFlicker.push({ m: panel.material, base: ei, sp: 0.004 + ti * 0.0013, ph: ti * 1.7 });
    else regDead(panel, ei);
    for (let k = 0; k < 3; k++) {  // glyph strips stacked down the face
      regDead(db(px + nx * 0.1, yb + ph * (0.2 + k * 0.27), pz + nz * 0.1,
         wide ? 0.06 : 0.55, 0.3, wide ? 0.55 : 0.06, "#f8fafc", "#f8fafc", 1.9), 1.9);
    }
  }

  // Checkerboard sign — bold graphic pop, Persona-5 energy.
  {
    const [x, z, w] = towers[3];
    const len = Math.hypot(x, z) || 1, nx = -x / len, nz = -z / len;
    const bx = x + nx * (w / 2 + 0.08), bz = z + nz * (w / 2 + 0.08);
    const wide = Math.abs(nx) >= Math.abs(nz);
    for (let r2 = 0; r2 < 3; r2++) for (let c2 = 0; c2 < 2; c2++) {
      const on = (r2 + c2) % 2 === 0;
      const off = (c2 - 0.5) * 0.52;
      const cell = db(bx + (wide ? 0 : off), 1.1 + r2 * 0.52, bz + (wide ? off : 0),
         wide ? 0.1 : 0.5, 0.5, wide ? 0.5 : 0.1,
         on ? CY : "#101830", on ? CY : undefined, on ? 1.6 : 0);
      if (on) regDead(cell, 1.6);
    }
  }

  // Skybridges linking the back-row towers, under-glow included.
  db(-10.75, 5.0, -19.25, 5.3, 0.34, 0.9, DARK);
  regDead(db(-10.75, 4.86, -19.25, 5.3, 0.1, 0.94, CY, CY, 1.2), 1.2);
  db(16.5, 4.2, -14.5, 4.4, 0.34, 0.9, DARK);
  regDead(db(16.5, 4.06, -14.5, 4.4, 0.1, 0.94, PK, PK, 1.2), 1.2);

  // Street level: avenue from the board's back edge to the torii +
  // cross street, light dashes instanced into one draw call. The
  // avenue sits right of center (x=5.5) so the torii nears the camera
  // axis — see the torii comment for why that matters for framing.
  db(5.5, -0.5, -16.1, 2.3, 0.06, 13.8, ROAD);
  db(0, -0.5, -10.9, 43, 0.05, 1.7, ROAD);
  db(0, -0.5, 12.6, 31, 0.05, 1.7, ROAD);       // near-side cross street
  db(16.5, -0.5, -0.4, 1.9, 0.055, 26, ROAD);    // right-side avenue (reaches the near street)
  db(-12.9, -0.5, 0.85, 1.7, 0.055, 23.5, ROAD); // west street: completes the grid around the board
  // Town snow cover: caps over every rooftop (the cityBlocks entries above)
  // plus thin blankets over the streets. citylife.js eases `cover` from the
  // weather's snowCover field; the mesh renders at count 0 when cover is 0.
  {
    const caps = [];
    for (const b of cityBlocks.list) {
      if (b.kind === 2) caps.push({ x: b.x, y: -0.5 + b.h, z: b.z, sx: b.w, sz: b.w });
      else caps.push({ x: b.bx, y: b.by + b.sy / 2, z: b.bz, sx: b.sx, sz: b.sz });
    }
    const streets = [[5.5, -16.1, 2.3, 13.8], [0, -10.9, 43, 1.7], [0, 12.6, 31, 1.7], [16.5, -0.4, 1.9, 26], [-12.9, 0.85, 1.7, 23.5]];
    for (const [rx, rz, rw, rd] of streets) caps.push({ x: rx, y: -0.44, z: rz, sx: rw + 0.5, sz: rd + 0.5 });
    const snowMat = new THREE.MeshStandardMaterial({ color: "#e9f1fa", roughness: 0.9, metalness: 0.02, emissive: "#dce9f7", emissiveIntensity: 0, transparent: true, opacity: 0 });
    decorMats.push(snowMat);
    const snowMesh = new THREE.InstancedMesh(box, snowMat, caps.length);
    snowMesh.frustumCulled = false;
    snowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    snowMesh.count = 0;
    // Zero-scale seed: a stray visibility toggle can never show unit cubes.
    dummy.position.set(0, -50, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0.001, 0.001, 0.001);
    dummy.updateMatrix();
    for (let i = 0; i < caps.length; i++) snowMesh.setMatrixAt(i, dummy.matrix);
    decorGroup.add(snowMesh);
    citySnow.mesh = snowMesh;
    citySnow.mat = snowMat;
    citySnow.caps = caps;
  }
  const dashes = [];
  for (let z2 = -10.2; z2 > -22.4; z2 -= 1.5) dashes.push([5.5, z2, 0.16, 0.75]);
  for (let x2 = -20.5; x2 <= 20.5; x2 += 1.7) dashes.push([x2, -10.9, 0.8, 0.16]);
  for (let x2 = -14.5; x2 <= 14.5; x2 += 1.7) dashes.push([x2, 12.6, 0.8, 0.16]);
  for (let z2 = -9.6; z2 <= 11.8; z2 += 1.6) dashes.push([16.5, z2, 0.16, 0.75]);
  for (let z2 = -10.2; z2 <= 11.9; z2 += 1.6) dashes.push([-12.9, z2, 0.16, 0.75]);
  const dashMat = new THREE.MeshBasicMaterial({ color: CY, fog: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  decorMats.push(dashMat);
  const dashMesh = new THREE.InstancedMesh(box, dashMat, dashes.length);
  dashMesh.frustumCulled = false;
  dashes.forEach(([dx, dz, sx, sz], i3) => {
    dummy.position.set(dx, -0.42, dz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(sx, 0.05, sz);
    dummy.updateMatrix();
    dashMesh.setMatrixAt(i3, dummy.matrix);
  });
  decorGroup.add(dashMesh);

  // Vending machines and lamps lining the avenue (faces toward x=5.5).
  // worm#219: the emissive faces + lamp heads register as dead-ables so the
  // blizzard grid blackout (and the EERIE broken-city pass) kill the street
  // lighting along with the signs — the whole electrical grid, not just the
  // towers. dmat() dedup means each shared material is one grid circuit.
  /** @type {[number, number, string][]} */
  const vendMachines = [[3.8, -12.3, CY], [7.2, -14.6, PK], [3.8, -17.2, PK], [7.2, -19.6, CY]];
  for (const [vx, vz, c] of vendMachines) {
    db(vx, -0.5, vz, 0.62, 0.95, 0.5, "#1a2340");
    regDead(db(vx + (vx < 5.5 ? 0.32 : -0.32), -0.36, vz, 0.05, 0.62, 0.36, c, c, 1.7), 1.7);
  }
  for (const lx of [4.05, 6.95]) for (const lz of [-11.6, -15.4, -19.2]) {
    db(lx, -0.5, lz, 0.09, 1.75, 0.09, "#2a3352");
    regDead(db(lx, 1.25, lz, 0.24, 0.12, 0.24, CY, CY, 2.0), 2.0);
  }
  for (const [lx2, lz2] of [[-2.5, 11.45], [9.5, 11.45], [1.2, 13.75], [-13.2, -2.5]]) {
    db(lx2, -0.5, lz2, 0.09, 1.75, 0.09, "#2a3352");
    regDead(db(lx2, 1.25, lz2, 0.24, 0.12, 0.24, CY, CY, 2.0), 2.0);
  }

  // ---- Set dressing: the ground reads as a lived-in street, not a
  // black box. Clutter (crates, dumpsters, AC units, pipes, barricades)
  // is one instanced draw; wet-asphalt puddle glows another. Hand-
  // placed along street edges, building bases and the crane's
  // construction zone — clear of the board, traffic lanes and landmarks.
  const props = [];   // [x, z, sx, sy, sz, color, rotY]
  const P = (x, z, sx, sy, sz, c, rot = 0) => props.push([x, z, sx, sy, sz, c, rot]);
  const CRATE = "#1a2340", GEAR = "#2a3352", BIN = "#16203c";
  // cross street (z=-10.9) edges + intersection corners
  P(-17.5, -9.95, 0.44, 0.4, 0.44, CRATE, 0.4);
  P(-14.2, -11.85, 0.5, 0.34, 0.4, GEAR);
  P(-6.5, -9.9, 0.36, 0.36, 0.36, CRATE, 0.9);
  P(8.2, -11.9, 0.46, 0.3, 0.46, GEAR, 0.2);
  P(12.6, -9.95, 0.4, 0.44, 0.4, CRATE, 0.6);
  P(17.8, -11.85, 0.5, 0.36, 0.44, GEAR);
  P(-9.5, -11.9, 0.9, 0.56, 0.55, BIN);
  P(3.2, -9.95, 0.85, 0.52, 0.5, BIN, 0.15);
  P(14.8, -11.9, 0.9, 0.56, 0.55, BIN, -0.3);
  P(-2.2, -11.8, 1.1, 0.42, 0.12, PK);
  P(4.0, -11.9, 1.05, 0.42, 0.12, PK, 0.1);
  P(7.0, -9.85, 1.0, 0.4, 0.12, CY, -0.15);
  P(-8.5, -9.8, 0.13, 0.9, 0.13, GEAR);
  P(8.6, -9.95, 0.4, 0.36, 0.4, CRATE, 0.5);
  // AC units + pipes hugging building bases
  P(-15.9, -3.5, 0.4, 0.32, 0.34, GEAR);
  P(-16.2, 5.6, 0.36, 0.3, 0.3, GEAR, 0.5);
  P(12.9, 6.2, 0.4, 0.34, 0.34, GEAR);
  P(14.9, -3.2, 0.14, 1.1, 0.14, GEAR);
  P(15.15, -3.2, 0.14, 0.8, 0.14, GEAR);
  // near-side street (z=12.6) edges
  P(-12.5, 13.6, 0.44, 0.36, 0.44, CRATE, 0.7);
  P(-8.2, 11.6, 0.38, 0.42, 0.38, GEAR, 0.3);
  P(1.6, 13.55, 0.4, 0.34, 0.4, CRATE, 0.5);
  P(6.8, 11.65, 0.46, 0.3, 0.46, GEAR);
  P(11.5, 13.6, 0.36, 0.4, 0.36, CRATE, 0.8);
  P(9.2, 11.7, 0.12, 0.85, 0.12, GEAR);
  P(9.45, 11.78, 0.12, 0.6, 0.12, GEAR);
  // avenue (x=5.5) edges, clear of vending + torii
  P(4.1, -13.4, 0.4, 0.36, 0.4, CRATE, 0.4);
  P(6.9, -16.2, 0.44, 0.3, 0.44, GEAR, 0.2);
  P(4.15, -18.6, 0.36, 0.4, 0.36, CRATE);
  P(6.85, -12.9, 0.14, 0.95, 0.14, GEAR);
  // right avenue (x=16.5) edges
  P(15.4, -6.5, 0.42, 0.34, 0.42, CRATE, 0.55);
  P(17.6, 3.2, 0.4, 0.38, 0.4, GEAR, 0.25);
  P(20.2, -12.6, 0.88, 0.54, 0.52, BIN, -0.2);
  P(15.5, 7.5, 0.13, 0.9, 0.13, GEAR);
  // west street (x=-12.9) edges
  P(-11.9, 2.5, 0.4, 0.36, 0.4, CRATE, 0.35);
  P(-13.95, -3.5, 0.44, 0.3, 0.44, GEAR, 0.6);
  P(-11.95, -6.5, 0.36, 0.32, 0.32, GEAR);
  P(-13.9, 8.6, 0.9, 0.5, 0.5, BIN, 0.4);
  // east alley clutter (between board edge and right avenue)
  P(12.8, -2.5, 0.88, 0.54, 0.52, BIN, 0.1);
  P(13.4, 0.8, 0.42, 0.38, 0.42, CRATE, 0.45);
  P(12.4, 4.6, 0.36, 0.32, 0.36, GEAR, 0.2);
  // construction zone under the crane (-22,-13)
  P(-20.8, -12.2, 0.46, 0.4, 0.46, CRATE, 0.3);
  P(-21.6, -14.2, 0.4, 0.34, 0.4, GEAR, 0.7);
  P(-22.8, -11.8, 0.36, 0.3, 0.36, CRATE);
  P(-20.2, -13.2, 1.15, 0.44, 0.12, PK, 0.5);
  P(-22.6, -14.9, 1.05, 0.42, 0.12, PK, -0.4);
  P(-21.2, -13.6, 0.13, 1.0, 0.13, GEAR);
  P(-21.45, -13.5, 0.13, 0.75, 0.13, GEAR);
  // Density keyed to the night profiles: buildings whose window grids
  // rolled bright (fracOf >= 0.55 — lowries seed i+50, towers i+200)
  // get the clutter clusters; the dark ones stay austere. Girder
  // pylons and garage columns ride this draw too.
  P(-17.9, -5.2, 0.42, 0.38, 0.42, CRATE, 0.3);
  P(-6.4, -13.1, 0.88, 0.52, 0.5, BIN, 0.3);
  P(-3.4, -14.6, 0.4, 0.34, 0.4, GEAR, 0.6);
  P(12.2, -6.6, 0.4, 0.36, 0.4, CRATE, 0.2);
  P(4.1, 11.2, 0.4, 0.36, 0.4, CRATE, 0.5);
  P(12.6, 11.4, 0.44, 0.3, 0.44, GEAR, 0.4);
  P(-14.4, -13.2, 0.4, 0.36, 0.4, CRATE, 0.7);
  P(-16.8, -12.4, 0.36, 0.32, 0.36, GEAR, 0.2);
  P(19.8, -11.5, 0.44, 0.3, 0.44, GEAR, 0.6);
  P(19.3, -12.5, 0.4, 0.36, 0.4, CRATE, 0.5);
  P(-24, -17.35, 0.3, 4.4, 0.3, DARKER);
  P(-4, -17.35, 0.3, 4.4, 0.3, DARKER);
  P(13, -17.35, 0.3, 4.4, 0.3, DARKER);
  P(-19.2, -18, 0.3, 3.6, 0.3, DARKER);
  P(-19.2, -4.5, 0.3, 3.6, 0.3, DARKER);
  P(-19.2, 14, 0.3, 3.6, 0.3, DARKER);
  P(14.2, -21.05, 0.24, 3.6, 0.24, DARK);
  P(14.2, -17.95, 0.24, 3.6, 0.24, DARK);
  P(16.5, -21.05, 0.24, 3.6, 0.24, DARK);
  P(16.5, -17.95, 0.24, 3.6, 0.24, DARK);
  P(18.8, -21.05, 0.24, 3.6, 0.24, DARK);
  P(18.8, -17.95, 0.24, 3.6, 0.24, DARK);
  const propMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0.05, fog: false });
  decorMats.push(propMat);
  const propMesh = new THREE.InstancedMesh(box, propMat, props.length);
  propMesh.frustumCulled = false;
  props.forEach(([px, pz, sx, sy, sz, c, rot], i6) => {
    dummy.position.set(px, -0.5 + sy / 2, pz);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    propMesh.setMatrixAt(i6, dummy.matrix);
    propMesh.setColorAt(i6, tmpColor.set(c));
  });
  decorGroup.add(propMesh);

  // Wet-asphalt glows: dimmed palette hues standing in for neon
  // reflections under the signs, vending machines and screens.
  const puddles = [
    [-8.3, -18.2, 1.1, 0.5, "#0c3d4d"], [-7.3, -19.9, 0.7, 0.4, "#0c3d4d"],
    [3.9, -12.9, 0.6, 0.4, "#0c3d4d"], [7.1, -15.3, 0.55, 0.4, "#4a1234"],
    [0.3, -10.1, 0.8, 0.45, "#4a1234"], [5.2, -19.8, 0.7, 0.4, "#4a1234"],
    [-10.2, 11.5, 0.65, 0.4, "#0c3d4d"], [16.3, 1.5, 0.6, 0.45, "#1c2a63"],
    [-12.7, 6.5, 0.55, 0.4, "#0c3d4d"], [-4.5, 11.9, 0.7, 0.4, "#1c2a63"],
    [13.2, -1.0, 0.6, 0.4, "#0c3d4d"], [-3.5, -9.6, 0.6, 0.4, "#1c2a63"],
    [7.2, -9.7, 0.55, 0.4, "#0c3d4d"],
    [16.5, -19.5, 1.7, 1.1, "#1c2a63"],     // light spill under the garage
  ];
  const pudMat = new THREE.MeshBasicMaterial({ fog: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  decorMats.push(pudMat);
  const pudMesh = new THREE.InstancedMesh(box, pudMat, puddles.length);
  pudMesh.frustumCulled = false;
  puddles.forEach(([qx, qz, sx, sz, c], i7) => {
    dummy.position.set(qx, -0.44, qz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(sx, 0.02, sz);
    dummy.updateMatrix();
    pudMesh.setMatrixAt(i7, dummy.matrix);
    pudMesh.setColorAt(i7, tmpColor.set(c));
  });
  decorGroup.add(pudMesh);

  // Vertical blade signs at key corners — the Shinjuku stack: panels
  // mounted perpendicular to the wall, readable from the street. One
  // instanced draw each for panels, glyphs and mount arms. The west
  // tower's stack is offset along the wall to clear its billboard.
  const bladePanels = [], bladeGlyphs = [], bladeArms = [];
  const BLADE_C = [CY, PK, IN];
  /** @type {[number, number, number, boolean, number, number, number][]} */
  const bladeRigs = [
    [-14.8, 4.4, 1.8, true, 3, 0, 0],
    [-15.3, -4.8, 2.0, true, 3, 1, 0],
    [13.4, -5.2, 1.9, true, 2, 2, 0],
    [-20.5, -9.5, 2, true, 5, 3, 0.95],
    [8.8, -14.5, 1.9, false, 3, 4, 0],
  ];
  for (const [bx, bz, bw, wide, n, seed, lat] of bladeRigs) {
    const len = Math.hypot(bx, bz) || 1;
    const nx = -bx / len, nz = -bz / len;
    const fx = bx + nx * (bw / 2 + 0.32) + (wide ? 0 : lat);
    const fz = bz + nz * (bw / 2 + 0.32) + (wide ? lat : 0);
    for (let k = 0; k < n; k++) {
      const py = 0.55 + k * 0.5;
      bladePanels.push([fx, py, fz, wide ? 0.14 : 0.55, 0.42, wide ? 0.55 : 0.14, BLADE_C[(seed + k) % 3]]);
      if ((seed + k) % 3 === 0)
        bladeGlyphs.push([fx + nx * 0.09, py, fz + nz * 0.09, wide ? 0.06 : 0.3, 0.16, wide ? 0.3 : 0.06]);
      if (k === 0 || k === n - 1)
        bladeArms.push([bx + nx * (bw / 2 + 0.16), py, bz + nz * (bw / 2 + 0.16), wide ? 0.32 : 0.06, 0.06, wide ? 0.06 : 0.32]);
    }
  }
  const bladePanelMat = new THREE.MeshBasicMaterial({ fog: false });
  const bladeGlyphMat = new THREE.MeshBasicMaterial({ color: "#f8fafc", fog: false });
  const bladeArmMat = new THREE.MeshStandardMaterial({ color: "#1c2542", roughness: 0.9, metalness: 0.05, fog: false });
  decorMats.push(bladePanelMat, bladeGlyphMat, bladeArmMat);
  const mkInst = (list, mat, noColor) => {
    const m = new THREE.InstancedMesh(box, mat, list.length);
    m.frustumCulled = false;
    list.forEach((e, i8) => {
      dummy.position.set(e[0], e[1], e[2]);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(e[3], e[4], e[5]);
      dummy.updateMatrix();
      m.setMatrixAt(i8, dummy.matrix);
      if (!noColor) m.setColorAt(i8, tmpColor.set(e[6]));
    });
    decorGroup.add(m);
  };
  mkInst(bladePanels, bladePanelMat, false);
  mkInst(bladeGlyphs, bladeGlyphMat, true);
  mkInst(bladeArms, bladeArmMat, true);

  // Overhead cable runs stitching the district together — the first
  // hint of the enclosure layer when the eye drifts up. One instanced
  // draw, rotated per span; ends land on tower faces or run off-frame.
  const cables = [
    [-12, 6.7, -16.75, 9.7, 0.605],       // tower0 <-> tower7
    [-17.75, 7.2, -18, 8.7, -2.91],       // tower2 <-> tower3
    [16.5, 5.4, -14.5, 5, -0.644],        // tower4 <-> tower8 (over skybridge)
    [0, 5.2, -10.9, 40, 0],               // district run over cross street
    [0, 4.8, 12.6, 31, 0],                // over near-side street
    [-12.9, 4.6, 0.85, 23.5, Math.PI / 2],// over west street
    [-19, 4.6, 7.5, 8.9, 2.034],          // tower5 <-> tower9
    [16.0, 5.6, -0.4, 26, Math.PI / 2],   // over right avenue (shifted W + raised clear of the worm#173 worksite span + crane lift cable)
  ];
  const cableMat = new THREE.MeshStandardMaterial({ color: "#26345c", roughness: 0.9, metalness: 0.05, fog: false });
  decorMats.push(cableMat);
  const cableMesh = new THREE.InstancedMesh(box, cableMat, cables.length);
  cableMesh.frustumCulled = false;
  cables.forEach(([cx, cy, cz, clen, cyt], i9) => {
    dummy.position.set(cx, cy, cz);
    dummy.rotation.set(0, cyt, 0);
    dummy.scale.set(clen, 0.08, 0.08);
    dummy.updateMatrix();
    cableMesh.setMatrixAt(i9, dummy.matrix);
  });
  decorGroup.add(cableMesh);

  // Overhead portal sign spanning the cross street — the key-area
  // anchor north of the board, two-tier, flickering top panel.
  db(0, -0.5, -9.85, 0.22, 2.6, 0.22, DARK);
  db(0, -0.5, -11.95, 0.22, 2.6, 0.22, DARK);
  db(0, 2.2, -10.9, 0.3, 0.26, 2.5, DARK);
  const portalSign = db(0, 1.55, -10.72, 1.9, 0.5, 0.1, CY, CY, 1.85);
  cityFlicker.push({ m: portalSign.material, base: 1.85, sp: 0.0038, ph: 1.3 });
  db(0, 1.62, -10.65, 1.2, 0.26, 0.06, "#f8fafc", "#f8fafc", 1.9);
  db(0, 1.02, -10.75, 1.2, 0.3, 0.08, PK, PK, 1.55);

  // Staging for the local review harness (worm#173): 1 = low open steel +
  // lit work deck, 2 = amber truss hoisted on the crane's hook, 3 = seated
  // span + glazed lower floors under an unfinished crown. Shipping default 3
  // keeps the normal unsynced view coherent. See the worksite block below.
  const worksStage = Math.min(3, Math.max(1, Math.round(ctx.worksStage ?? 3)));
  // Construction crane on the east side — the city is always being
  // built. West placement projected above the frame top in every
  // camera state (dead draws); at this distance only geometry within
  // ~30 units keeps its top inside the frame. Jib leans over the
  // right avenue, hook and all. The hook stays down only while lifting
  // (stage 2); once the span is seated (stage 3) it retracts up toward the
  // jib so "bridge seated, crane clear" reads unambiguously.
  db(19.5, -0.5, -0.5, 0.28, 8, 0.28, "#1a2340");
  db(17.65, 7.5, -0.5, 3.7, 0.22, 0.26, "#1a2340");       // jib (-x)
  db(20.45, 7.3, -0.5, 1.7, 0.3, 0.3, "#1a2340");         // counter-jib (+x)
  db(21.1, 7.12, -0.5, 0.5, 0.46, 0.4, DARKER);           // counterweight
  db(19.75, 7.02, -0.5, 0.5, 0.42, 0.45, "#1a2340");      // cab
  const hookDrop = worksStage === 3 ? 0.6 : 1.7;          // hook retracted when seated
  const hookCableMesh = db(16.6, 7.5 - hookDrop, -0.5, 0.05, hookDrop, 0.05, DARKER);   // hook cable (from jib top)
  const hookLightMesh = db(16.6, 7.34 - hookDrop, -0.5, 0.16, 0.16, 0.16, PK, PK, 1.8); // hook light
  // worm#179 (I3): recorded handles only — while a confirmed landmark pose
  // drives the animated worksite sequence, these static hook meshes are
  // hidden so the sequence's own cable/hook is the ONLY hook on site.
  cityWorks.meshes.push(hookCableMesh, hookLightMesh);

  // ---- worm#173 (I1) east worksite ----------------------------------------
  // An unfinished pair of offset cores rising around a strip of open sky,
  // with the lit truss the crane hoists across the gap. Scenery only — NO
  // worm interaction in either direction (no collision, sensor, path,
  // scoring, hazard, terrain or progress input). The crane above is the ONLY
  // crane: this reuses its hook (16.6, 5.72, -0.5) as the lift anchor and
  // never draws a second mast/jib. Staged for the local review harness via
  // ctx.worksStage — 1 = low open steel + lit work deck, 2 = amber truss
  // hoisted across the gap, 3 = seated span + glazed lower floors under an
  // unfinished crown — with a shipping default of 3 so the normal unsynced
  // view stays coherent. cityWorks records stable component IDs plus the
  // hook/pickup/bridge-seat/crown anchors (world coords, full sizes,
  // base-vs-center Y) so I3 can animate the hoist without re-measuring
  // meshes. Palette per the issue: deep indigo steel, patchy warm occupancy,
  // restrained cyan edges — never an emissive slab.
  const WSTEEL = "#1a2340", WSTEEL2 = "#232c4e", WGLASS = "#101d42";
  const WARM = "#f59e0b", WARM2 = "#fbbf24";
  // Offset cores: A (west/south) and B (east/north) differ in z, footprint
  // and height. Both clear the right avenue (x 15.55..17.45), the board and
  // the monorail chords; the parked car at (14.75,-0.6) stays clear of A.
  const coreA = { x: 14.1, z: -0.35, w: 1.1, d: 1.1 };
  const coreB = { x: 18.15, z: -0.65, w: 1.2, d: 1.2 };
  // Full height ladder (west/east) — the animated sequence grows through
  // these same steps; exported via cityWorks.art so it never re-measures.
  const CORE_H_LADDER = [{ a: 2.4, b: 2.9 }, { a: 3.2, b: 3.8 }, { a: 5.9, b: 6.8 }];
  const coreH = CORE_H_LADDER[worksStage - 1];
  const GIRDER_H = 0.32;
  const SEAT_Y = 4.2;                        // seated span girder baseY
  const seatCenter = SEAT_Y + GIRDER_H / 2;  // 4.36
  const suspCenter = seatCenter + 0.5;       // hoisted span centre (stage 2)
  const HOOK = { x: 16.6, y: 5.72, z: -0.5 };    // existing crane hook centre
  const PICKUP = { x: 18.8, z: 1.4 };         // truss staging yard (span <2)
  const midX = (coreA.x + coreB.x) / 2, midZ = (coreA.z + coreB.z) / 2;
  // Span runs east-west (axis-aligned). The cores are offset only ~0.3 in z,
  // so the girder ends overlap both core footprints and read as seated without
  // a per-mesh yaw — which also keeps the theme-isolation harness (whose stub
  // db() has no .rotation) valid.
  const spanLen = Math.hypot(coreB.x - coreA.x, coreB.z - coreA.z) + 0.2;

  const wSteel = [];  // batched indigo steel {x,yBase,z,sx,sy,sz,c}
  const wGlass = [];  // patchy warm occupancy [x,y,z,c] (stage 3)
  const wComps = [];  // stable component records for cityWorks

  // Open-steel skeleton: corner columns + perimeter girts at floor levels.
  const wFrame = (core, h) => {
    const { x: cx, z: cz, w, d } = core;
    for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]])
      wSteel.push({ x: cx + ox * (w / 2 - 0.07), yBase: -0.5, z: cz + oz * (d / 2 - 0.07), sx: 0.14, sy: h, sz: 0.14, c: WSTEEL });
    const floors = Math.max(1, Math.round(h / 1.2));
    for (let f = 1; f <= floors; f++) {
      const y = -0.5 + (h * f) / (floors + 0.25);
      wSteel.push({ x: cx, yBase: y, z: cz - d / 2 + 0.05, sx: w, sy: 0.09, sz: 0.09, c: WSTEEL2 });
      wSteel.push({ x: cx, yBase: y, z: cz + d / 2 - 0.05, sx: w, sy: 0.09, sz: 0.09, c: WSTEEL2 });
      wSteel.push({ x: cx - w / 2 + 0.05, yBase: y, z: cz, sx: 0.09, sy: 0.09, sz: d, c: WSTEEL2 });
      wSteel.push({ x: cx + w / 2 - 0.05, yBase: y, z: cz, sx: 0.09, sy: 0.09, sz: d, c: WSTEEL2 });
    }
  };
  wFrame(coreA, coreH.a);
  wFrame(coreB, coreH.b);
  wComps.push({ id: "core-west", kind: "core", x: coreA.x, yBase: -0.5, z: coreA.z, sx: coreA.w, sy: coreH.a, sz: coreA.d, yRef: "base" });
  wComps.push({ id: "core-east", kind: "core", x: coreB.x, yBase: -0.5, z: coreB.z, sx: coreB.w, sy: coreH.b, sz: coreB.d, yRef: "base" });

  // Lit work deck (stage 1-2): scaffold platform on the west core jutting
  // toward the gap with a warm work lamp — construction activity, not glow.
  if (worksStage <= 2) {
    const workDeckY = 2.2;
    const deckMesh = db(coreA.x + 0.35, workDeckY, coreA.z, 1.4, 0.1, 0.85, WSTEEL2);
    const deckLamp = db(coreA.x + 0.85, workDeckY + 0.1, coreA.z + 0.12, 0.34, 0.3, 0.12, WARM, WARM, 1.8);
    regDead(deckLamp, 1.8);
    cityWorks.meshes.push(deckMesh, deckLamp);
    wComps.push({ id: "work-deck", kind: "deck", x: coreA.x + 0.35, yBase: workDeckY, z: coreA.z, sx: 1.4, sy: 0.1, sz: 0.85, yRef: "base" });
  }

  // Glazed lower floors + unfinished crown (stage 3). The glazed volume is a
  // dark indigo mass inset inside the steel frame; warm occupancy rides one
  // instanced draw and stays patchy (~30% of cells) so it never reads as an
  // emissive slab. The crown above stays open steel.
  if (worksStage === 3) {
    for (let ci = 0; ci < 2; ci++) {
      const core = ci === 0 ? coreA : coreB;
      const h = ci === 0 ? coreH.a : coreH.b;
      const glazeH = Math.min(h - 1.1, SEAT_Y + 0.55);
      const glazeMesh = db(core.x, -0.5, core.z, core.w - 0.16, glazeH, core.d - 0.16, WGLASS);
      cityWorks.meshes.push(glazeMesh);
      const gx = core.w - 0.16, gz = core.d - 0.16;
      const rows = Math.max(1, Math.floor((glazeH - 0.3) / 0.62));
      const faceSgn = [1, -1, -1, 1], faceIsZ = [true, true, false, false]; // +z,-z,-x,+x
      for (let r = 0; r < rows; r++) {
        const wy = -0.28 + r * 0.62;
        for (let fi = 0; fi < 4; fi++) {
          const sgn = faceSgn[fi], isZ = faceIsZ[fi];
          const along = isZ ? gx : gz;
          const cols = Math.max(1, Math.floor(along / 0.44));
          for (let c = 0; c < cols; c++) {
            if (((c * 73 + r * 151 + fi * 37 + 11) % 997) / 997 >= 0.3) continue;
            const lat = (c - (cols - 1) / 2) * 0.44;
            const wx = isZ ? core.x + lat : core.x + sgn * (gx / 2 + 0.02);
            const wz = isZ ? core.z + sgn * (gz / 2 + 0.02) : core.z + lat;
            wGlass.push([wx, wy, wz, (c + r + fi) % 4 === 0 ? WARM2 : WARM]);
          }
        }
      }
      // Unfinished crown: sparse rebar stubs + one partial ring beam.
      const coreTop = -0.5 + h;
      for (const [ox, oz, hh] of [[-1, -1, 0.55], [1, -1, 0.4], [-1, 1, 0.45], [1, 1, 0.6], [0, 0, 0.35]])
        wSteel.push({ x: core.x + ox * (core.w / 2 - 0.12), yBase: coreTop, z: core.z + oz * (core.d / 2 - 0.12), sx: 0.07, sy: hh, sz: 0.07, c: WSTEEL2 });
      wSteel.push({ x: core.x, yBase: coreTop + 0.3, z: core.z - core.d / 2 + 0.1, sx: core.w * 0.7, sy: 0.06, sz: 0.06, c: WSTEEL2 });
    }
    const crownTip = db(coreB.x, -0.5 + coreH.b + 0.62, coreB.z, 0.1, 0.1, 0.1, CY, CY, 1.4);
    regDead(crownTip, 1.4);
    cityWorks.meshes.push(crownTip);
    wComps.push({ id: "crown", kind: "crown", x: coreB.x, yBase: -0.5 + coreH.b, z: coreB.z, sx: coreB.w, sy: 0.6, sz: coreB.d, yRef: "base" });
    wComps.push({ id: "glazing", kind: "glazing", x: midX, yBase: -0.5, z: midZ, sx: 0, sy: 0, sz: 0, yRef: "base" });
  }

  // The span: girder + deck + amber light strip + restrained cyan deck-edge
  // lighting, rotated to run core A -> core B. Hoisted (stage 2) it hangs from
  // the hook above the cores on a lift cable; seated (stage 3) it lands at
  // SEAT_Y, lands on both cores and the crane is clear (no cable).
  if (worksStage >= 2) {
    const trussY = worksStage === 2 ? suspCenter : seatCenter;
    const girderMesh = db(midX, trussY - GIRDER_H / 2, midZ, spanLen, GIRDER_H, 0.5, WSTEEL);
    const flangeMesh = db(midX, trussY + GIRDER_H / 2, midZ, spanLen, 0.1, 0.62, WSTEEL2);
    // Amber work-light rides the deck top so the truss reads WARM from the
    // review angles; the cyan stays a restrained edge accent (the issue's
    // palette: an amber truss with cyan edges, never an emissive slab).
    const amberStrip = db(midX, trussY + GIRDER_H / 2 + 0.1, midZ, spanLen, 0.09, 0.22, WARM, WARM, 1.8);
    regDead(amberStrip, 1.8);
    for (const s of [-1, 1]) {
      const cyanEdge = db(midX, trussY + GIRDER_H / 2 + 0.02, midZ + s * 0.29, spanLen, 0.04, 0.04, CY, CY, 0.5);
      regDead(cyanEdge, 0.5);
      cityWorks.meshes.push(cyanEdge);
    }
    cityWorks.meshes.push(girderMesh, flangeMesh, amberStrip);
    wComps.push({ id: "span", kind: "span", x: midX, yBase: trussY - GIRDER_H / 2, z: midZ, sx: spanLen, sy: GIRDER_H, sz: 0.5, yRef: "base", seated: worksStage === 3 });
    if (worksStage === 2) {
      const cabBase = suspCenter + GIRDER_H / 2 + 0.1;
      const cabH = HOOK.y - cabBase;
      const cabMesh = db(HOOK.x, cabBase, HOOK.z, 0.06, cabH, 0.06, WSTEEL2);
      cityWorks.meshes.push(cabMesh);
      wComps.push({ id: "lift-cable", kind: "cable", x: HOOK.x, yBase: cabBase, z: HOOK.z, sx: 0.06, sy: cabH, sz: 0.06, yRef: "base" });
    }
  }

  // Batched draws: one instanced steel skeleton, one instanced glazing mesh.
  if (wSteel.length) {
    const steelMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0.02, fog: false });
    decorMats.push(steelMat);
    const steelMesh = new THREE.InstancedMesh(box, steelMat, wSteel.length);
    steelMesh.frustumCulled = false;
    wSteel.forEach((b, i) => {
      dummy.position.set(b.x, b.yBase + b.sy / 2, b.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(b.sx, b.sy, b.sz);
      dummy.updateMatrix();
      steelMesh.setMatrixAt(i, dummy.matrix);
      steelMesh.setColorAt(i, tmpColor.set(b.c));
    });
    decorGroup.add(steelMesh);
    cityWorks.meshes.push(steelMesh);
  }
  if (wGlass.length) {
    const glassMat = new THREE.MeshBasicMaterial({ fog: false });
    decorMats.push(glassMat);
    const glassMesh = new THREE.InstancedMesh(box, glassMat, wGlass.length);
    glassMesh.frustumCulled = false;
    wGlass.forEach(([wx, wy, wz, c], i) => {
      dummy.position.set(wx, wy, wz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(0.16);
      dummy.updateMatrix();
      glassMesh.setMatrixAt(i, dummy.matrix);
      glassMesh.setColorAt(i, tmpColor.set(c));
    });
    decorGroup.add(glassMesh);
    cityWorks.meshes.push(glassMesh);
    const gBase = new Float32Array(wGlass.length * 3);
    if (glassMesh.instanceColor) gBase.set(glassMesh.instanceColor.array);
    cityWindows.meshes.push({ mesh: glassMesh, base: gBase, count: wGlass.length });
  }

  cityWorks.stage = worksStage;
  cityWorks.components = wComps;
  cityWorks.anchors = {
    hook: { x: HOOK.x, y: HOOK.y, z: HOOK.z, yRef: "center", note: "crane hook-light lift anchor (stage-2 hoist at y=5.72); the visual hook retracts to y=6.82 once the span is seated in stage 3" },
    pickup: { x: PICKUP.x, y: 0, z: PICKUP.z, yRef: "base", note: "truss staging yard east of the avenue; span hoisted from stage 2" },
    bridgeSeat: { x: midX, y: SEAT_Y, z: midZ, yRef: "base", note: "seated span girder baseY; girder centre = y + 0.16" },
    crown: { x: coreB.x, y: -0.5 + coreH.b, z: coreB.z, yRef: "base", note: "top of the taller east core; unfinished crown above" },
  };
  cityWorks.built = true;
  // worm#179 (I3): geometry contract for the animated worksite sequence —
  // the SAME numbers the static art above is built from, exported once so
  // rigs/cyber-works.js + works-sequence.js never re-measure meshes. Pure
  // data, frozen at build time.
  cityWorks.art = Object.freeze({
    hookRest: Object.freeze({ x: 16.6, y: 6.82, z: -0.5 }),
    yard: Object.freeze({ x: PICKUP.x, y: GIRDER_H / 2, z: PICKUP.z }),
    seat: Object.freeze({ x: midX, y: seatCenter, z: midZ }),
    hoverY: suspCenter,
    girderH: GIRDER_H,
    spanLen: spanLen,
    cableTopY: 7.5,
    liftGap: 0.6,
    tiltMax: 0.055,
    coreBase: -0.5,
    coreHeights: CORE_H_LADDER.map((h) => [h.a, h.b]),
    glazeH: Math.min(CORE_H_LADDER[2].a - 1.1, SEAT_Y + 0.55),
    deckTopY: 2.3,
    cores: [Object.freeze({ ...coreA }), Object.freeze({ ...coreB })],
  });

  // ---- City ground: the district finally sits on a surface. Plate
  // jitter over the horizon plane (r <= 30) reads as worn asphalt
  // panels; lot aprons + stall paint finish two lots. One instanced
  // draw. Plate tops stay 0.005 under the street/tile undersides so
  // nothing z-fights.
  const gdet = [];   // [x, yBase, z, sx, sy, sz, color]
  const G = (x, y, z, sx, sy, sz, c) => gdet.push([x, y, z, sx, sy, sz, c]);
  const PLATE_C = ["#0c142e", "#0e1734", "#0b1228", "#0d1530", "#101a3a"];
  for (let gi = -11; gi <= 11; gi++) for (let gj = -11; gj <= 11; gj++) {
    const gx = gi * 2.6, gz = gj * 2.6;
    if (gx * gx + gz * gz > 900) continue;
    G(gx, -0.515, gz, 2.35, 0.01, 2.35, PLATE_C[(((gi * 31 + gj * 17) % 5) % 5 + 5) % 5]);
  }
  G(13.6, -0.51, -8.2, 2.6, 0.015, 2.8, "#101a3a");       // east lot apron
  G(-19, -0.51, -1.5, 2.6, 0.015, 2.8, "#101a3a");        // west lot apron
  for (const lx of [12.7, 13.3, 13.9, 14.5]) G(lx, -0.49, -8.2, 0.05, 0.015, 1.9, "#46537a");
  for (const lx of [-19.8, -19, -18.2]) G(lx, -0.49, -1.5, 0.05, 0.015, 1.9, "#46537a");
  const gdMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, metalness: 0.02, fog: false });
  decorMats.push(gdMat);
  const gdMesh = new THREE.InstancedMesh(box, gdMat, gdet.length);
  gdMesh.frustumCulled = false;
  gdet.forEach(([gx2, gy, gz2, sx, sy, sz, c], i10) => {
    dummy.position.set(gx2, gy + sy / 2, gz2);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    gdMesh.setMatrixAt(i10, dummy.matrix);
    gdMesh.setColorAt(i10, tmpColor.set(c));
  });
  decorGroup.add(gdMesh);

  // Parked cars — 31 static cars across street shoulders, the two
  // lots, the alley and both parking structures. Dark bodies, one
  // instanced draw.
  const parked = [];  // [x, yCenter, z, sx, sy, sz, color, rotY]
  const PCARS = ["#1a2340", "#16203c", "#232c4e", "#2a3352", "#1c2542", "#20294a"];
  const PKC = (x, y, z, c, rot = 0, long = "z") =>
    parked.push([x, y, z, long === "z" ? 0.3 : 0.62, 0.2, long === "z" ? 0.62 : 0.3, c, rot]);
  PKC(14.75, -0.4, -7.6, PCARS[0]);
  PKC(14.75, -0.4, -0.6, PCARS[1]);
  PKC(14.75, -0.4, 5.6, PCARS[2]);
  PKC(-18.5, -0.4, -12.45, PCARS[3], 0.08, "x");
  PKC(-12, -0.4, -12.45, PCARS[1], -0.06, "x");
  PKC(-5.5, -0.4, -12.45, PCARS[2], 0.1, "x");
  PKC(2, -0.4, -12.45, PCARS[3], -0.08, "x");
  PKC(11.5, -0.4, -12.45, PCARS[3], 0.06, "x");
  PKC(-11, -0.4, 14.15, PCARS[1], -0.1, "x");
  PKC(-3, -0.4, 14.15, PCARS[0], 0.07, "x");
  PKC(8.5, -0.4, 14.15, PCARS[2], -0.05, "x");
  PKC(14.2, -0.4, 14.15, PCARS[3], 0.1, "x");
  PKC(-14.85, -0.4, -6.8, PCARS[0], 0.06);
  PKC(-14.85, -0.4, -2, PCARS[1], -0.05);
  PKC(-14.85, -0.4, 7.5, PCARS[2], 0.09);
  PKC(3.95, -0.4, -14.5, PCARS[3], 0.05);
  PKC(3.95, -0.4, -19.8, PCARS[0], -0.07);
  PKC(13, -0.39, -8.2, PCARS[1], 0.12);
  PKC(13.6, -0.39, -8.2, PCARS[2], -0.1);
  PKC(14.2, -0.39, -8.2, PCARS[3], 0.15);
  PKC(-19.4, -0.39, -1.5, PCARS[0], -0.12);
  PKC(-18.6, -0.39, -1.5, PCARS[1], 0.1);
  PKC(15.3, -0.4, -20.4, PCARS[0]);
  PKC(17.5, -0.4, -18.6, PCARS[1]);
  PKC(15.1, 1.78, -20.4, PCARS[2]);
  PKC(16.7, 1.78, -18.6, PCARS[3]);
  PKC(18.1, 1.78, -20.4, PCARS[0]);
  PKC(11.55, 0.88, -13.15, PCARS[1]);
  PKC(11.55, 2.98, -13.15, PCARS[2]);
  PKC(12.45, 0.88, -13.15, PCARS[2]);
  PKC(12.45, 2.98, -13.15, PCARS[3]);
  // Flats district + broken garage: shoulders of the new streets, the
  // derelict lots, and cars racked inside the open-deck garage.
  PKC(-4.6, -0.4, 14.15, PCARS[2], 0.08);
  PKC(-7.4, -0.4, 13.4, PCARS[0], -0.12, "x");
  PKC(-7.35, -0.4, 19.9, PCARS[4], 0.06, "x");
  PKC(-2.2, -0.4, 19.7, PCARS[1], -0.05, "x");
  PKC(4.3, -0.4, 17.2, PCARS[3], 0.1, "x");
  PKC(1.4, -0.4, 13.2, PCARS[5], -0.08, "x");
  PKC(9.2, -0.4, 15.9, PCARS[0], 0.14);
  PKC(-9.6, -0.4, 19.8, PCARS[2], -0.1, "x");
  PKC(0.6, -0.4, 20.2, PCARS[1], 0.05);
  PKC(2.6, -0.4, 21.4, PCARS[4], -0.13);
  PKC(4.0, -0.4, 20.0, PCARS[3], 0.09);
  PKC(0.9, 1.51, 21.0, PCARS[2], -0.06);
  PKC(2.8, 1.51, 20.2, PCARS[0], 0.12);
  PKC(0.8, 3.09, 21.0, PCARS[5], 0.04);
  const pkMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.8, metalness: 0.1, fog: false });
  decorMats.push(pkMat);
  const pkMesh = new THREE.InstancedMesh(box, pkMat, parked.length);
  pkMesh.frustumCulled = false;
  parked.forEach(([px, py, pz, sx, sy, sz, c, rot], i11) => {
    dummy.position.set(px, py, pz);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    pkMesh.setMatrixAt(i11, dummy.matrix);
    pkMesh.setColorAt(i11, tmpColor.set(c));
  });
  decorGroup.add(pkMesh);

  // Monorail guide girders — the trains used to hang as light-bars
  // with nothing under them. Dark deck + dim guide-light strip; the
  // pylons ride the props draw on clear footprints.
  db(0, 3.9, -17.35, 54, 0.22, 0.5, DARK);
  db(0, 3.94, -17.08, 54, 0.07, 0.06, CY, CY, 1.4);
  db(-19.2, 3.1, 0, 0.5, 0.22, 42, DARK);
  db(-18.92, 3.14, 0, 0.06, 0.07, 42, PK, PK, 1.4);

  // Two-level open-deck garage, NE district — due-east placement
  // projected off-frame right in every camera state; here it fills
  // the flat far band at 6/9. Cars ride the parked draw; columns the
  // props draw.
  db(16.5, 1.5, -19.5, 5, 0.18, 3.5, DARK);
  db(16.5, 3.1, -19.5, 5, 0.16, 3.5, DARKER);
  db(16.5, 3.26, -17.79, 5, 0.08, 0.07, PK, PK, 1.6);
  db(14.04, 3.26, -19.5, 0.07, 0.08, 3.5, PK, PK, 1.2);
  db(18.7, 3.26, -18.05, 0.08, 0.7, 0.08, DARK);
  db(18.7, 3.96, -18.05, 0.5, 0.5, 0.12, PK, PK, 1.8);
  db(18.7, 4.06, -17.97, 0.18, 0.3, 0.06, "#f8fafc", "#f8fafc", 1.9);

  // Automated stack parking, north-centre — open front shows the cars
  // racked inside; the PK blade is the signage it needs.
  db(12, -0.5, -13.9, 1.8, 5.2, 0.8, DARKER);
  db(11.17, -0.5, -13.3, 0.14, 5.2, 1.2, DARK);
  db(12.83, -0.5, -13.3, 0.14, 5.2, 1.2, DARK);
  for (const dy of [0.7, 1.75, 2.8, 3.85]) db(12, dy, -13.3, 1.8, 0.08, 1.2, DARK);
  db(12, 4.7, -13.5, 2, 0.14, 1.4, DARKER);
  db(12, 4.84, -12.83, 2, 0.07, 0.07, PK, PK, 1.6);
  db(12.95, 1.2, -13.5, 0.1, 2.6, 0.4, PK, PK, 1.7);

  // Landmark: neon torii capping the avenue — Tokyo, in our palette.
  // Corner-sweep projection probe: the follow-cam target wanders over
  // x±6/z±4.5, and far-district geometry rises off the frame's top
  // edge when the camera pans right (+x) — an off-axis perspective
  // effect. Standing the gate near the camera axis (x=5.5, not 0) and
  // capping its top at ~2.2 keeps every corner state clip-free; the
  // centered 3.1-tall gate could not (ceiling drops to ~1.5 at x=0).
  const tz = -21.5;
  db(4.25, -0.5, tz, 0.44, 2.15, 0.44, PK, PK, 0.5);
  db(6.75, -0.5, tz, 0.44, 2.15, 0.44, PK, PK, 0.5);
  db(5.5, 1.65, tz, 4.0, 0.32, 0.58, PK, PK, 0.7);        // kasagi
  db(3.55, 1.97, tz, 0.45, 0.22, 0.6, PK, PK, 0.7);       // upturned ends
  db(7.45, 1.97, tz, 0.45, 0.22, 0.6, PK, PK, 0.7);
  db(5.5, 1.28, tz, 3.3, 0.24, 0.38, PK, PK, 0.55);       // nuki
  db(5.5, 1.39, tz + 0.2, 0.5, 0.58, 0.09, CY, CY, 1.6);  // glyph plaque

  // District markers framing the play field's corners.
  for (const [mx, mz] of [[-11.7, -9.2], [11.7, -9.2], [-11.7, 9.2], [11.7, 9.2]]) {
    db(mx, -0.5, mz, 0.42, 1.25, 0.42, DARK);
    db(mx, 0.75, mz, 0.3, 0.3, 0.3, CY, CY, 1.8);
  }

  // Near-side kiosk row filling the bottom-left approach. Placed a
  // bit right of the board edge so the camera's rightward pan states
  // (target x=+6) do not sweep it off the left frame edge. Rooftop
  // light beams and the holo-ring were cut: the default camera looks
  // down, so sky-high geometry projects off-frame — dead draws. The
  // row sits just north of the near-side cross street (shops facing it).
  /** @type {[number, number, string][]} */
  const kiosks = [[-10.6, 9.6, CY], [-11.4, 10.7, PK], [-9.8, 11.1, CY]];
  for (const [kx, kz, c] of kiosks) {
    db(kx, -0.5, kz, 0.7, 0.85, 0.55, DARK);
    db(kx + 0.36, -0.34, kz, 0.05, 0.55, 0.4, c, c, 1.7);
  }
  db(-10.8, -0.5, 10.1, 0.09, 1.6, 0.09, "#2a3352");
  db(-10.8, 1.1, 10.1, 0.22, 0.12, 0.22, CY, CY, 2.0);

  // ---- The Flats: the broken side of the city (south of the board). ----
  // Same neon vocabulary as the north district, run down: patched streets,
  // skeletal frames, collapsed wings, hazard strobes where the power
  // half-works. Two new streets + a spur complete the grid so the district
  // reads as connected instead of cut off.
  db(-6.0, -0.5, 17.2, 1.7, 0.05, 10.8, ROAD);   // S1 runs z from the cross street
  db(-3.0, -0.5, 18.5, 22, 0.05, 1.7, ROAD);     // S2 runs x
  db(2.5, -0.5, 15.1, 1.4, 0.05, 5.1, ROAD);     // S3 spur: cross street -> S2
  const fdashes = [];
  for (let z2 = 12.4; z2 <= 22.0; z2 += 1.5) fdashes.push([-6.0, z2, 0.16, 0.75]);
  for (let x2 = -13.4; x2 <= 7.4; x2 += 1.7) fdashes.push([x2, 18.5, 0.8, 0.16]);
  for (let z2 = 13.2; z2 <= 17.0; z2 += 1.5) fdashes.push([2.5, z2, 0.16, 0.75]);
  const fdashMesh = new THREE.InstancedMesh(box, dashMat, fdashes.length);
  fdashMesh.frustumCulled = false;
  fdashes.forEach(([dx, dz, sx, sz], i) => {
    dummy.position.set(dx, -0.42, dz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(sx, 0.05, sz);
    dummy.updateMatrix();
    fdashMesh.setMatrixAt(i, dummy.matrix);
  });
  decorGroup.add(fdashMesh);

  // Ruin bodies: stepped blocks, a skeleton frame, a collapsed warehouse,
  // derelict sheds, the broken garage. One instanced draw.
  const ruins = [];  // [x, yBase, z, sx, sy, sz, color]
  const RU = (x, y, z, sx, sy, sz, c) => ruins.push([x, y, z, sx, sy, sz, c]);
  const SCORCH = "#0a0f1e";
  // R1 stepped block
  RU(-10.8, -0.5, 14.7, 3.0, 2.6, 2.6, DARK);
  RU(-10.5, 2.1, 14.5, 2.2, 1.7, 2.0, DARKER);
  RU(-10.2, 3.8, 14.3, 1.3, 1.1, 1.2, DARK);
  // R2 skeleton frame — posts, floor slabs, one surviving wall
  for (const [px2, pz2] of [[-14.3, 15.6], [-12.3, 15.6], [-14.3, 17.4], [-12.3, 17.4]])
    RU(px2, -0.5, pz2, 0.16, 4.2, 0.16, "#232c4e");
  RU(-13.3, 1.3, 16.5, 2.3, 0.12, 2.1, DARKER);
  RU(-13.3, 2.5, 16.5, 2.3, 0.12, 2.1, DARKER);
  RU(-13.3, 3.7, 16.5, 2.3, 0.12, 2.1, DARK);
  RU(-14.32, -0.5, 16.5, 0.1, 4.2, 2.1, DARK);
  // R3 collapsed warehouse — main block, crumpled wing, scorch face
  RU(-8.6, -0.5, 16.9, 2.6, 2.3, 2.2, DARKER);
  RU(-7.5, -0.5, 17.8, 1.3, 0.85, 1.4, DARK);
  RU(-8.6, 0.2, 15.77, 1.4, 1.2, 0.06, SCORCH);
  // R4/R5 derelict sheds (kept low south of S2)
  RU(-11.5, -0.5, 21.2, 2.2, 1.6, 1.8, DARK);
  RU(-12.2, 1.1, 21.6, 0.8, 0.5, 0.7, DARKER);
  for (const [px2, pz2] of [[-9.5, 20.8], [-7.7, 20.8], [-9.5, 22.4], [-7.7, 22.4]])
    RU(px2, -0.5, pz2, 0.14, 1.5, 0.14, "#232c4e");
  RU(-8.6, 1.0, 21.6, 2.1, 0.14, 1.9, DARKER);
  RU(-8.6, -0.5, 22.45, 2.1, 0.9, 0.1, DARK);
  // R6 damaged mid-rise + R7 L-warehouse
  RU(-2.7, -0.5, 14.5, 2.0, 3.6, 1.9, DARKER);
  RU(-2.7, 1.1, 13.52, 1.2, 1.0, 0.06, SCORCH);
  RU(-0.4, -0.5, 16.4, 2.2, 2.6, 1.6, DARK);
  RU(0.9, -0.5, 17.1, 1.2, 1.9, 1.3, DARKER);
  // R8 stepped block + R9 tenement
  RU(7.7, -0.5, 16.5, 2.4, 2.8, 2.2, DARK);
  RU(8.0, 2.3, 16.2, 1.5, 1.4, 1.3, DARKER);
  RU(9.9, -0.5, 13.8, 1.7, 3.0, 1.6, DARKER);
  // R10 broken open-deck garage — snapped deck, sheared post
  RU(2.2, 1.25, 20.8, 4.8, 0.16, 3.4, DARK);
  RU(0.9, 2.85, 20.8, 2.2, 0.14, 3.4, DARKER);
  RU(4.0, 2.85, 21.4, 1.8, 0.14, 2.2, DARKER);
  RU(-0.1, -0.5, 19.3, 0.2, 3.35, 0.2, "#232c4e");
  RU(2.2, -0.5, 19.3, 0.2, 3.35, 0.2, "#232c4e");
  RU(4.5, -0.5, 19.3, 0.2, 1.75, 0.2, "#232c4e");
  RU(-0.1, -0.5, 22.3, 0.2, 3.35, 0.2, "#232c4e");
  RU(2.2, -0.5, 22.3, 0.2, 3.35, 0.2, "#232c4e");
  RU(4.5, -0.5, 22.3, 0.2, 0.9, 0.2, "#232c4e");
  // R11 ruined shed
  RU(5.8, -0.5, 21.5, 1.6, 1.4, 1.6, DARK);
  RU(6.4, 0.9, 21.9, 0.7, 0.4, 0.6, DARKER);
  const ruinMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, metalness: 0.03, fog: false });
  decorMats.push(ruinMat);
  const ruinMesh = new THREE.InstancedMesh(box, ruinMat, ruins.length);
  ruinMesh.frustumCulled = false;
  ruins.forEach(([rx, ry, rz, sx, sy, sz, c], i) => {
    dummy.position.set(rx, ry + sy / 2, rz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    ruinMesh.setMatrixAt(i, dummy.matrix);
    ruinMesh.setColorAt(i, tmpColor.set(c));
  });
  decorGroup.add(ruinMesh);

  // Worn-street clutter: rubble, barricades, potholes, patch plates,
  // manholes. One instanced draw (ground-based like the props draw).
  const wear = [];  // [x, z, sx, sy, sz, color, rotY]
  const W = (x, z, sx, sy, sz, c, rot = 0) => wear.push([x, z, sx, sy, sz, c, rot]);
  const RUB = ["#2a3352", "#39415f", "#232c4e"];
  for (const [rx2, rz2, rs] of [
    [-7.2, 17.2, 0.4], [-6.9, 17.9, 0.3], [-7.6, 18.2, 0.34], [-6.8, 16.9, 0.26], [-7.9, 17.6, 0.3],
    [-13.9, 15.9, 0.3], [-12.7, 17.1, 0.26], [-13.1, 15.4, 0.34],
    [4.9, 22.0, 0.3], [5.3, 22.4, 0.26], [-11.9, 20.6, 0.34], [-11.2, 21.9, 0.26],
  ]) W(rx2, rz2, rs, rs * 0.6, rs * 0.85, RUB[Math.abs(Math.round(rx2 * 7 + rz2 * 3)) % 3], (rx2 + rz2) % 1);
  W(-6.95, 18.05, 1.0, 0.42, 0.12, "#f59e0b", 0.5);
  W(-6.95, 18.05, 0.9, 0.12, 0.15, "#f8fafc", 0.5);
  W(-8.1, 15.55, 1.0, 0.42, 0.12, "#f59e0b", -0.2);
  W(0.9, 19.35, 1.0, 0.42, 0.12, "#f59e0b", 0.1);
  W(3.5, 12.85, 1.0, 0.42, 0.12, "#f59e0b", 0.35);
  W(-6.2, 14.2, 0.5, 0.02, 0.4, "#070c1c");
  W(-5.7, 16.8, 0.42, 0.02, 0.5, "#070c1c", 0.4);
  W(-6.3, 20.4, 0.55, 0.02, 0.4, "#070c1c", -0.3);
  W(-10.2, 18.3, 0.45, 0.02, 0.5, "#070c1c", 0.2);
  W(1.8, 18.7, 0.5, 0.02, 0.42, "#070c1c");
  W(-1.4, 12.9, 0.4, 0.02, 0.45, "#070c1c", 0.5);
  W(-9.4, 18.8, 0.8, 0.015, 0.55, "#141d3c", 0.15);
  W(-3.2, 18.2, 0.7, 0.015, 0.5, "#141d3c");
  W(2.5, 14.6, 0.6, 0.015, 0.7, "#141d3c", 0.3);
  W(-6.0, 12.4, 0.9, 0.015, 0.5, "#141d3c", -0.2);
  W(5.6, 18.8, 0.7, 0.015, 0.5, "#141d3c", 0.4);
  W(-6.0, 15.6, 0.3, 0.02, 0.3, "#1c2542");
  W(-2.0, 18.5, 0.3, 0.02, 0.3, "#1c2542");
  W(2.5, 16.2, 0.28, 0.02, 0.28, "#1c2542");
  W(-12.0, 12.9, 0.3, 0.02, 0.3, "#1c2542");
  const wearMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, metalness: 0.03, fog: false });
  decorMats.push(wearMat);
  const wearMesh = new THREE.InstancedMesh(box, wearMat, wear.length);
  wearMesh.frustumCulled = false;
  wear.forEach(([wx, wz, sx, sy, sz, c, rot], i) => {
    dummy.position.set(wx, -0.5 + sy / 2, wz);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    wearMesh.setMatrixAt(i, dummy.matrix);
    wearMesh.setColorAt(i, tmpColor.set(c));
  });
  decorGroup.add(wearMesh);

  // Dead street lamps (power half-out) + one amber lamp still on the
  // hazard circuit.
  db(-7.25, -0.5, 14.9, 0.09, 1.75, 0.09, "#2a3352");
  db(-7.25, 1.25, 14.9, 0.24, 0.12, 0.24, "#141d3c");
  db(0.7, -0.5, 19.9, 0.09, 1.75, 0.09, "#2a3352");
  db(0.7, 1.25, 19.9, 0.24, 0.12, 0.24, "#141d3c");
  db(-4.85, -0.5, 20.7, 0.09, 1.75, 0.09, "#2a3352");
  const lampH = db(-4.85, 1.25, 20.7, 0.24, 0.12, 0.24, "#f59e0b", "#f59e0b", 1.8);
  cityHazards.push({ m: lampH.material, base: 1.8, sp: 0.0031, ph: 2.6 });

  // Hazard strobes: double-flash amber where the district's power
  // half-works. Unique emissive intensities keep each light on its own
  // material so the phases never sync.
  for (const [hx, hz, hei] of [[-7.15, 13.2, 1.9], [-4.85, 17.0, 2.0], [-11.8, 17.45, 2.1], [6.8, 19.65, 1.95]]) {
    db(hx, -0.5, hz, 0.09, 1.6, 0.09, "#2a3352");
    const head = db(hx, 1.1, hz, 0.2, 0.16, 0.2, "#f59e0b", "#f59e0b", hei);
    cityHazards.push({ m: head.material, base: hei, sp: 0.004 + hei * 0.0004, ph: Math.abs(hx + hz) });
  }
  for (const [cx2, cy2, cz2, cei] of [[-13.3, 3.85, 16.5, 2.0], [8.0, 3.75, 16.2, 2.1], [-10.2, 4.95, 14.3, 1.95]]) {
    const tip = db(cx2, cy2, cz2, 0.16, 0.16, 0.16, "#f59e0b", "#f59e0b", cei);
    cityHazards.push({ m: tip.material, base: cei, sp: 0.0036, ph: Math.abs(cx2 * 2 + cz2) });
  }

  // Half-dead shop signs: R6's amber panel + the garage's, one segment
  // each still stuttering on the flicker circuit.
  db(-2.7, 2.3, 13.5, 1.1, 0.34, 0.1, "#f59e0b", "#f59e0b", 1.4);
  const r6seg = db(-2.7, 2.36, 13.44, 0.5, 0.2, 0.06, "#fbbf24", "#fbbf24", 1.8);
  cityFlicker.push({ m: r6seg.material, base: 1.8, sp: 0.006, ph: 1.1 });
  db(2.2, 3.05, 19.05, 1.7, 0.5, 0.1, "#141d3c");
  const gseg = db(2.2, 3.12, 18.99, 0.8, 0.28, 0.06, "#f59e0b", "#f59e0b", 1.7);
  cityFlicker.push({ m: gseg.material, base: 1.7, sp: 0.005, ph: 2.8 });

  // ---- Rooftop life: water towers, AC boxes, dishes, masts, roof
  // gardens, crates, and a few people up there. One instanced draw. ----
  const gear = [];  // [x, yBase, z, sx, sy, sz, color]
  const GR = (x, y, z, sx, sy, sz, c) => gear.push([x, y, z, sx, sy, sz, c]);
  const TANK = "#2a3352", ACU = "#39415f", GARDEN = "#3f7a52", PLANT = "#4ade80", FIG = "#c9b394";
  // R1 top (y 4.9): water tower + AC + amber-jacket figure
  GR(-10.65, 4.9, 14.25, 0.08, 0.3, 0.08, "#232c4e");
  GR(-10.35, 4.9, 14.55, 0.08, 0.3, 0.08, "#232c4e");
  GR(-10.5, 5.2, 14.4, 0.52, 0.44, 0.52, TANK);
  GR(-9.9, 4.9, 14.6, 0.3, 0.24, 0.28, ACU);
  GR(-10.6, 4.9, 14.7, 0.11, 0.24, 0.11, "#f59e0b");
  GR(-10.6, 5.14, 14.7, 0.09, 0.09, 0.09, FIG);
  // R2 skeleton top: masts
  GR(-13.6, 3.82, 16.2, 0.06, 1.1, 0.06, "#232c4e");
  GR(-13.0, 3.82, 16.8, 0.06, 0.8, 0.06, "#232c4e");
  // R3 roof (y 1.8): crates, vent, pink-jacket figure
  GR(-8.9, 1.8, 16.6, 0.3, 0.26, 0.3, "#7c5a1e");
  GR(-8.4, 1.8, 17.1, 0.26, 0.22, 0.26, "#2a3352");
  GR(-8.6, 1.8, 17.4, 0.24, 0.14, 0.24, ACU);
  GR(-8.2, 1.8, 16.4, 0.11, 0.24, 0.11, "#ec4899");
  GR(-8.2, 2.04, 16.4, 0.09, 0.09, 0.09, FIG);
  // R6 roof (y 3.1): garden, dish, cyan-jacket figure, AC
  GR(-2.9, 3.1, 14.3, 0.9, 0.07, 0.7, GARDEN);
  GR(-3.1, 3.17, 14.2, 0.16, 0.2, 0.16, PLANT);
  GR(-2.7, 3.17, 14.5, 0.14, 0.16, 0.14, PLANT);
  GR(-2.3, 3.1, 14.7, 0.06, 0.3, 0.06, "#232c4e");
  GR(-2.3, 3.4, 14.7, 0.34, 0.22, 0.05, "#2a3352");
  GR(-3.3, 3.1, 14.8, 0.11, 0.24, 0.11, "#22d3ee");
  GR(-3.3, 3.34, 14.8, 0.09, 0.09, 0.09, FIG);
  GR(-2.2, 3.1, 14.1, 0.28, 0.22, 0.26, ACU);
  // R7 roof (y 2.1): AC + antenna
  GR(-0.7, 2.1, 16.2, 0.3, 0.24, 0.28, ACU);
  GR(-0.1, 2.1, 16.6, 0.06, 0.9, 0.06, "#232c4e");
  // R8 top tier (y 3.7): tank, crate, white-jacket figure
  GR(8.2, 3.7, 16.0, 0.44, 0.38, 0.44, TANK);
  GR(7.6, 3.7, 16.4, 0.28, 0.24, 0.28, "#7c5a1e");
  GR(8.3, 3.7, 16.5, 0.11, 0.24, 0.11, "#e2e8f0");
  GR(8.3, 3.94, 16.5, 0.09, 0.09, 0.09, FIG);
  // R9 roof (y 3.0): garden strip + mast
  GR(9.9, 3.0, 13.6, 0.8, 0.07, 0.5, GARDEN);
  GR(10.1, 3.07, 13.5, 0.14, 0.18, 0.14, PLANT);
  GR(9.5, 3.0, 14.0, 0.06, 0.85, 0.06, "#232c4e");
  // R10 garage roof (y 2.99): wrecked AC + white-jacket keeper
  GR(0.6, 2.99, 20.4, 0.3, 0.24, 0.28, ACU);
  GR(1.2, 2.99, 21.6, 0.11, 0.24, 0.11, "#e2e8f0");
  GR(1.2, 3.23, 21.6, 0.09, 0.09, 0.09, FIG);
  // Pre-existing south low-rises, west tower, kiosks get gear too.
  GR(2.8, 1.3, 10.2, 0.28, 0.22, 0.26, ACU);
  GR(7.5, 1.7, 10.4, 0.06, 0.7, 0.06, "#232c4e");
  GR(11.2, 1.4, 10.8, 0.26, 0.2, 0.26, ACU);
  GR(5.2, 1.9, 14.6, 0.3, 0.24, 0.28, ACU);
  GR(12.4, 1.5, 14.6, 0.5, 0.4, 0.5, TANK);
  GR(-17, 4.5, 11.5, 0.46, 0.4, 0.46, TANK);
  GR(-16.6, 4.5, 11.9, 0.06, 1.0, 0.06, "#232c4e");
  GR(-17.4, 4.5, 11.1, 0.28, 0.22, 0.26, ACU);
  GR(-10.6, 0.35, 9.6, 0.24, 0.18, 0.22, ACU);
  // West + east mid-rise gear so those streets feel inhabited too.
  GR(-16, 8.5, -14, 0.5, 0.42, 0.5, TANK);
  GR(-15.4, 8.5, -14.5, 0.28, 0.22, 0.26, ACU);
  GR(-16.5, 8.5, -13.4, 0.06, 0.9, 0.06, "#232c4e");
  GR(-20.5, 5.5, -9.5, 0.44, 0.38, 0.44, TANK);
  GR(-20.0, 5.5, -9.0, 0.26, 0.2, 0.26, ACU);
  GR(14.5, 6.5, -16, 0.5, 0.42, 0.5, TANK);
  GR(15.0, 6.5, -16.5, 0.28, 0.22, 0.26, ACU);
  GR(14.0, 6.5, -15.4, 0.06, 0.8, 0.06, "#232c4e");
  GR(13.4, 1.8, -5.2, 0.26, 0.2, 0.26, ACU);
  GR(13.8, 2.4, 2.2, 0.3, 0.24, 0.28, ACU);
  GR(18.9, 1.5, -4.2, 0.44, 0.38, 0.44, TANK);
  GR(18.9, 1.5, 2.8, 0.26, 0.2, 0.26, ACU);
  // ---- Rooftop hobbies: the activity up there should read as something
  // people DO. Each vignette is small — a welder on the R2 mast deck, a
  // painter freshening the R6 wall beside the scorch, a busker with floating
  // notes, a stargazer, a grill cook, a chess pair, a laundry line between
  // the R5 posts and a drone handler. Static gear rides the instanced GR
  // draw; only the animated bits (weld spark, grill embers, drone blink)
  // join cityFlicker, each with a unique intensity so phases never sync. ----
  {
    // Welder repairing the R2 mast deck — spark flickers at the mast head.
    GR(-13.35, 3.82, 16.5, 0.11, 0.24, 0.11, "#f97316");
    GR(-13.35, 4.06, 16.5, 0.09, 0.09, 0.09, FIG);
    const spark = db(-13.6, 4.92, 16.2, 0.1, 0.1, 0.1, "#fbbf24", "#fbbf24", 2.5);
    cityFlicker.push({ m: spark.material, base: 2.5, sp: 0.006, ph: 1.1 });
    // Painter on the R6 roof edge, fresh coats on the wall below the scorch.
    GR(-1.95, 3.1, 13.85, 0.11, 0.24, 0.11, "#818cf8");
    GR(-1.95, 3.34, 13.85, 0.09, 0.09, 0.09, FIG);
    GR(-1.8, 3.1, 13.75, 0.07, 0.12, 0.07, "#f43f5e");   // spray can
    db(-1.9, 1.5, 13.5, 0.34, 0.3, 0.06, CY, CY, 0.9);
    db(-1.9, 2.15, 13.5, 0.28, 0.24, 0.06, PK, PK, 0.9);
    db(-1.85, 0.7, 13.5, 0.22, 0.18, 0.06, "#f59e0b", "#f59e0b", 0.95);
    // Busker on the R3 warehouse roof — case open, notes drifting up.
    GR(-9.4, 1.8, 17.3, 0.11, 0.24, 0.11, "#6366f1");
    GR(-9.4, 2.04, 17.3, 0.09, 0.09, 0.09, FIG);
    GR(-9.15, 1.8, 17.15, 0.18, 0.12, 0.12, "#7c4a21");
    db(-9.55, 2.5, 17.35, 0.08, 0.08, 0.02, CY, CY, 1.4);
    db(-9.35, 2.72, 17.45, 0.07, 0.07, 0.02, PK, PK, 1.4);
    // Stargazer on the R8 top tier — telescope aimed past the tank.
    GR(7.55, 3.7, 15.75, 0.11, 0.24, 0.11, "#4ade80");
    GR(7.55, 3.94, 15.75, 0.09, 0.09, 0.09, FIG);
    GR(7.75, 3.7, 15.65, 0.06, 0.38, 0.06, "#232c4e");
    GR(7.85, 4.02, 15.7, 0.34, 0.09, 0.09, "#39415f");
    // Grill cook on the R10 deck — embers flicker, smoke puffs rise.
    GR(1.55, 2.99, 21.35, 0.3, 0.22, 0.24, "#1a2340");
    const ember = db(1.55, 3.21, 21.35, 0.2, 0.04, 0.14, "#f97316", "#f97316", 2.6);
    cityFlicker.push({ m: ember.material, base: 2.6, sp: 0.004, ph: 3.7 });
    GR(1.6, 3.45, 21.3, 0.1, 0.1, 0.1, "#39415f");
    GR(1.68, 3.68, 21.38, 0.08, 0.08, 0.08, "#2a3352");
    // Chess pair on the R7 roof — two figures around a low table.
    GR(-1.15, 2.1, 16.9, 0.3, 0.16, 0.3, "#232c4e");
    GR(-1.2, 2.26, 16.85, 0.05, 0.07, 0.05, "#f8fafc");
    GR(-1.1, 2.26, 16.95, 0.05, 0.07, 0.05, "#0f172a");
    GR(-1.42, 2.1, 16.7, 0.1, 0.2, 0.1, "#f59e0b");
    GR(-1.42, 2.3, 16.7, 0.08, 0.08, 0.08, FIG);
    GR(-0.92, 2.1, 16.7, 0.1, 0.2, 0.1, "#9be7ff");
    GR(-0.92, 2.3, 16.7, 0.08, 0.08, 0.08, FIG);
    // Laundry line strung between the R5 shed posts — cloths on the line.
    GR(-8.6, 0.97, 20.8, 1.8, 0.03, 0.03, "#39415f");
    GR(-9.1, 0.77, 20.8, 0.16, 0.2, 0.04, "#22d3ee");
    GR(-8.6, 0.77, 20.8, 0.16, 0.2, 0.04, "#f8fafc");
    GR(-8.1, 0.77, 20.8, 0.16, 0.2, 0.04, "#ec4899");
    // Drone handler on the R1 roof — parked quadcopter, blink light live.
    GR(-9.6, 4.9, 14.35, 0.11, 0.24, 0.11, "#818cf8");
    GR(-9.6, 5.14, 14.35, 0.09, 0.09, 0.09, FIG);
    GR(-9.6, 5.5, 14.3, 0.16, 0.06, 0.16, "#1a2340");
    const droneLight = db(-9.6, 5.44, 14.3, 0.06, 0.05, 0.06, "#f43f5e", "#f43f5e", 2.7);
    cityFlicker.push({ m: droneLight.material, base: 2.7, sp: 0.005, ph: 5.3 });
    // Extra planters on the R9 roof garden.
    GR(9.7, 3.07, 13.45, 0.12, 0.16, 0.12, PLANT);
    GR(10.25, 3.07, 13.8, 0.12, 0.14, 0.12, PLANT);
  }
  const gearMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0.05, fog: false });
  decorMats.push(gearMat);
  const gearMesh = new THREE.InstancedMesh(box, gearMat, gear.length);
  gearMesh.frustumCulled = false;
  gear.forEach(([gx2, gy2, gz2, sx, sy, sz, c], i) => {
    dummy.position.set(gx2, gy2 + sy / 2, gz2);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    gearMesh.setMatrixAt(i, dummy.matrix);
    gearMesh.setColorAt(i, tmpColor.set(c));
  });
  decorGroup.add(gearMesh);

  // ---- Landmarks: every azimuth gets somewhere to look. The far ring
  // beyond keeps the box feeling deep no matter which way you orbit. ----
  const lands = [];  // [x, yBase, z, sx, sy, sz, color, rotY]
  const LN = (x, y, z, sx, sy, sz, c, rot = 0) => lands.push([x, y, z, sx, sy, sz, c, rot]);
  // L1 megatower, north-northeast: tiers + crown rings + beacon.
  LN(20, -0.5, -42, 2.8, 8, 2.8, "#0c142e");
  LN(20, 7.5, -42, 2.0, 4.5, 2.0, "#0e1734");
  LN(20, 12, -42, 1.2, 1.6, 1.2, "#0c142e");
  // L2 arcology pyramid, southwest: stepped ziggurat.
  LN(-38, -0.5, 26, 6.0, 2.0, 6.0, "#0b1228");
  LN(-38, 1.5, 26, 4.6, 2.0, 4.6, "#0d1530");
  LN(-38, 3.5, 26, 3.2, 1.9, 3.2, "#0b1228");
  LN(-38, 5.4, 26, 1.8, 1.8, 1.8, "#0d1530");
  // L3 needle spire, east.
  LN(46, -0.5, 6, 0.8, 10.5, 0.8, "#0c142e");
  LN(46, 6.0, 6, 1.7, 0.12, 0.12, "#131c3a");
  LN(46, 7.6, 6, 1.4, 0.12, 0.12, "#131c3a");
  LN(46, 9.1, 6, 1.1, 0.12, 0.12, "#131c3a");
  // L4 orbital anchor, west: massive base + shaft.
  LN(-46, -0.5, -8, 3.6, 2.6, 3.6, "#0b1228");
  LN(-46, 2.1, -8, 0.55, 8.5, 0.55, "#0e1734");
  // L5 holo-ring platform, north.
  LN(-6, -0.5, -44, 1.8, 0.6, 1.8, "#0d1530");
  // L6 skyway ribbon, southeast arc, on three pylons.
  LN(33, 2.0, 29, 15, 0.35, 0.7, "#0c142e", -0.62);
  LN(29.3, -0.5, 26.4, 0.45, 2.5, 0.45, "#101a3a");
  LN(33, -0.5, 29, 0.45, 2.5, 0.45, "#101a3a");
  LN(36.7, -0.5, 31.6, 0.45, 2.5, 0.45, "#101a3a");
  // Ring 3: the haze layer — darkest, bluest, sparsest. South blocks stay
  // low (behind the default camera); skip anything that would collide
  // with a landmark.
  const rwin = [];  // ruin + landmark + haze windows, own mesh
  const COLDWIN = [CY, "#9be7ff", IN];
  const AMBERWIN = ["#f59e0b", "#fbbf24"];
  const LAND_MARKS = [[20, -42], [-38, 26], [46, 6], [-46, -8], [-6, -44], [33, 29]];
  const HAZE = ["#1e3a5f", "#27507a", "#16324f"];
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * Math.PI * 2 + 0.47;
    const r = 44 + ((i * 31) % 12);
    const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
    if (LAND_MARKS.some(([lx, lz]) => Math.hypot(x - lx, z - lz) < 6)) continue;
    const w = 2.8 + ((i * 19) % 5) * 0.45;
    const h = z > 10 ? 3 + ((i * 23) % 4) : 4.5 + ((i * 23) % 6);
    LN(x, -0.5, z, w, h, w, i % 2 ? "#0a102a" : "#0c1330");
    winGrid(x, z, w, h, -x / (Math.hypot(x, z) || 1), -z / (Math.hypot(x, z) || 1), i + 500, HAZE, 0.55, rwin);
  }
  const landMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, metalness: 0.02, fog: false });
  decorMats.push(landMat);
  const landMesh = new THREE.InstancedMesh(box, landMat, lands.length);
  landMesh.frustumCulled = false;
  lands.forEach(([lx, ly, lz, sx, sy, sz, c, rot], i) => {
    dummy.position.set(lx, ly + sy / 2, lz);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    landMesh.setMatrixAt(i, dummy.matrix);
    landMesh.setColorAt(i, tmpColor.set(c));
  });
  decorGroup.add(landMesh);

  // Landmark windows: lit rows on the near faces only.
  winGrid(-10.8, 14.7, 3.0, 2.6, 0, -1, 301, COLDWIN, 0.5, rwin);
  winGrid(-10.8, 14.7, 3.0, 2.6, 1, 0, 311, COLDWIN, 0.4, rwin);
  winGrid(-8.6, 16.9, 2.6, 2.3, 0, -1, 302, AMBERWIN, 0.4, rwin);
  winGrid(-2.7, 14.5, 2.0, 3.6, 0, -1, 303, COLDWIN, 0.45, rwin);
  winGrid(-0.4, 16.4, 2.2, 2.6, 0, -1, 304, COLDWIN, 0.4, rwin);
  winGrid(7.7, 16.5, 2.4, 2.8, 0, -1, 305, AMBERWIN, 0.35, rwin);
  winGrid(9.9, 13.8, 1.7, 3.0, 0, -1, 306, COLDWIN, 0.4, rwin);
  winGrid(5.8, 21.5, 1.6, 1.4, 0, -1, 307, AMBERWIN, 0.3, rwin);
  winGrid(-11.5, 21.2, 2.2, 1.6, 0, -1, 308, COLDWIN, 0.3, rwin);
  winGrid(5.2, 14.6, 2.0, 2.4, 0, -1, 309, COLDWIN, 0.35, rwin);
  winGrid(12.4, 14.6, 1.8, 2.0, 0, -1, 310, AMBERWIN, 0.3, rwin);
  winGrid(20, -42, 2.8, 8, 0, 1, 401, [CY, "#9be7ff", IN], 0.5, rwin);
  winGrid(-38, 26, 6.0, 2.0, 0, 1, 402, ["#f59e0b", "#fbbf24"], 0.4, rwin);
  winGrid(-46, -8, 3.6, 2.6, 0, 1, 403, [CY, IN], 0.45, rwin);
  winGrid(46, 6, 0.8, 10.5, 0, 1, 404, [PK, "#9be7ff"], 0.3, rwin);
  const rwinMat = new THREE.MeshBasicMaterial({ fog: false });
  decorMats.push(rwinMat);
  const rwinMesh = new THREE.InstancedMesh(box, rwinMat, rwin.length);
  rwinMesh.frustumCulled = false;
  rwin.forEach(([wx, wy, wz, c], i) => {
    dummy.position.set(wx, wy, wz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(0.16);
    dummy.updateMatrix();
    rwinMesh.setMatrixAt(i, dummy.matrix);
    rwinMesh.setColorAt(i, tmpColor.set(c));
  });
  decorGroup.add(rwinMesh);
  // EERIE broken-city snapshot (same contract as winMesh above).
  {
    const base = new Float32Array(rwin.length * 3);
    if (rwinMesh.instanceColor) base.set(rwinMesh.instanceColor.array);
    cityWindows.meshes.push({ mesh: rwinMesh, base, count: rwin.length });
  }

  // Landmark accents: crown rings, mast tips, the holo-ring platform's
  // light column + hovering cube ring, skyway running lights.
  db(20, 12.05, -42, 2.15, 0.1, 2.15, CY, CY, 1.5);
  db(20, 12.45, -42, 1.9, 0.1, 1.9, CY, CY, 1.5);
  db(20, 12.85, -42, 1.6, 0.1, 1.6, PK, PK, 1.6);
  db(20, 13.6, -42, 0.1, 1.6, 0.1, "#1a2340");
  const l1tip = db(20, 15.2, -42, 0.26, 0.26, 0.26, PK, PK, 2.3);
  cityFlicker.push({ m: l1tip.material, base: 2.3, sp: 0.0021, ph: 0.7 });
  db(-38, 7.2, 26, 0.12, 1.5, 0.12, "#1a2340");
  const l2tip = db(-38, 8.7, 26, 0.22, 0.22, 0.22, "#f59e0b", "#f59e0b", 2.0);
  cityFlicker.push({ m: l2tip.material, base: 2.0, sp: 0.0017, ph: 2.2 });
  db(46, 10.0, 6, 0.14, 1.3, 0.14, "#1a2340");
  const l3tip = db(46, 11.3, 6, 0.2, 0.2, 0.2, PK, PK, 2.2);
  cityFlicker.push({ m: l3tip.material, base: 2.2, sp: 0.0025, ph: 4.1 });
  db(46, 4.5, 6, 0.95, 0.1, 0.95, CY, CY, 1.3);
  db(-46, 10.6, -8, 1.0, 0.12, 1.0, CY, CY, 1.6);
  const l4tip = db(-46, 10.9, -8, 0.2, 0.3, 0.2, IN, IN, 2.1);
  cityFlicker.push({ m: l4tip.material, base: 2.1, sp: 0.0019, ph: 5.3 });
  db(-6, -0.5, -44, 0.3, 7.0, 0.3, CY, CY, 1.05);
  const holoMat = new THREE.MeshStandardMaterial({ color: CY, roughness: 0.4, metalness: 0.1, emissive: CY, emissiveIntensity: 1.7, fog: false });
  decorMats.push(holoMat);
  const holoMesh = new THREE.InstancedMesh(box, holoMat, 22);
  holoMesh.frustumCulled = false;
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * Math.PI * 2;
    dummy.position.set(-6 + Math.cos(a) * 2.8, 7.4 + Math.sin(a * 3) * 0.18, -44 + Math.sin(a) * 2.8);
    dummy.rotation.set(0, a, 0);
    dummy.scale.setScalar(0.34);
    dummy.updateMatrix();
    holoMesh.setMatrixAt(i, dummy.matrix);
  }
  decorGroup.add(holoMesh);
  cityFlicker.push({ m: holoMat, base: 1.7, sp: 0.0016, ph: 3.3 });
  for (let t = -6; t <= 6.01; t += 2) {
    const px2 = 33 + t * 0.814, pz2 = 29 + t * 0.581;
    db(px2, 2.35, pz2, 0.14, 0.14, 0.14, t % 4 === 0 ? "#f59e0b" : CY, t % 4 === 0 ? "#f59e0b" : CY, 1.7);
  }
}

