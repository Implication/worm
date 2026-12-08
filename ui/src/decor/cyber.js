// Neon-Shinjuku layout shared by the CYBER decor builder and the city-life rig.
export const CITY = {
  // Chords nudged off the tower faces so the guide girders under the
  // trains clear tower[-13.5,-19], tower[14.5,-16] and tower[-20.5,-9.5].
  trackA: { y: 4.3, z: -17.35, x0: -27, x1: 27 },  // far monorail, runs x
  trackB: { y: 3.5, x: -19.2, z0: -21, z1: 21 },   // side monorail, runs z
};
export const cityFlicker = [];          // {m, base, sp, ph} billboard materials
export const cityState = { beaconMat: null };  // pulsing antenna-tip material

export function build(ctx) {
  const { db, THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;
  cityFlicker.length = 0;
  cityState.beaconMat = null;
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
  const winGrid = (x, z, w, h, nx, nz, seed, pal, fracMul = 1) => {
    const cols = Math.max(1, Math.floor((w - 0.3) / 0.45));
    const rows = Math.max(1, Math.floor((h - 0.4) / 0.6));
    const wide = Math.abs(nx) >= Math.abs(nz);
    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
      if (((c * 73 + r * 151 + seed * 397) % 997) / 997 >= fracOf(seed) * fracMul) continue;
      const lat = (c - (cols - 1) / 2) * 0.42;
      const wy = -0.1 + r * 0.6;
      const col = pal[(c + r + seed) % pal.length];
      wins.push(wide
        ? [x + nx * (w / 2 + 0.05), wy, z + lat, col]
        : [x + lat, wy, z + nz * (w / 2 + 0.05), col]);
    }
  };
  for (let i = 0; i < 20; i++) {
    const ang = (i / 20) * Math.PI * 2 + 0.13;
    const r = 25 + ((i * 37) % 8);
    const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
    const w = 2 + ((i * 13) % 5) * 0.55;
    let h = 5.5 + ((i * 29) % 9);
    if (z < -10 && h < 10) h = 10 + ((i * 23) % 6);  // north-arc boost fills the top band
    db(x, -0.5, z, w, h, w, i % 2 ? DARKER : "#111a38");
    if (h > 11) {  // mast + beacon on the tallest
      db(x, -0.5 + h, z, 0.16, 1.1, 0.16, DARKER);
      db(x, -0.5 + h + 1.1, z, 0.22, 0.22, 0.22, PK, PK, 2.0);
    }
    const len = Math.hypot(x, z) || 1;
    winGrid(x, z, w, h, -x / len, -z / len, i, [CY, PK, IN, "#9be7ff"]);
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
    winGrid(x, z, w, h, -x / len, -z / len, i + 100, [IN, "#9be7ff"], 0.5);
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
  }

  // Low-rise clusters and the far ring render as two instanced draws;
  // instance colors carry the dark-block variation (white base mats).
  const blockMat = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0.02, fog: false });
  decorMats.push(blockMat);
  const blockMesh = new THREE.InstancedMesh(box, blockMat, lowries.length);
  blockMesh.frustumCulled = false;
  lowries.forEach(([x, z, w, h], i4) => {
    dummy.position.set(x, -0.5 + h / 2, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(w, h, w * 0.9);
    dummy.updateMatrix();
    blockMesh.setMatrixAt(i4, dummy.matrix);
    blockMesh.setColorAt(i4, tmpColor.set(i4 % 3 === 0 ? DARKER : i4 % 3 === 1 ? DARK : "#111a38"));
  });
  decorGroup.add(blockMesh);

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
  });
  decorGroup.add(ring2Mesh);

  // Holo-signs on three low-rise roofs. The flickering one carries a
  // unique dmat intensity so it never shares a material with a band.
  for (const [rx, rz, rh, c, ei, flick] of [[-16.6, -0.8, 3.0, CY, 1.75, true], [8.8, -14.5, 2.6, PK, 1.9, false], [7.5, 10.4, 2.2, IN, 1.7, false]]) {
    const panel = db(rx, -0.5 + rh, rz, 0.9, 0.5, 0.12, c, c, ei);
    if (flick) cityFlicker.push({ m: panel.material, base: ei, sp: 0.0052, ph: 2.9 });
  }

  // Far-district ad screens: mid-height emissive panels standing in the
  // far-ring gaps so the upper band of the frame reads as city, not open
  // gradient. Tops may clip at extreme pan states — skyline class, fine.
  for (const [ax, az, c, ei, flick] of [[-8, -19, CY, 2.05, true], [2.5, -23.5, PK, 1.85, false], [12, -21, IN, 1.95, false]]) {
    db(ax - 0.9, -0.5, az, 0.18, 1.5, 0.18, DARK);
    db(ax + 0.9, -0.5, az, 0.18, 1.5, 0.18, DARK);
    const panel = db(ax, 1.0, az, 2.6, 1.4, 0.14, c, c, ei);
    if (flick) cityFlicker.push({ m: panel.material, base: ei, sp: 0.0046, ph: 4.2 });
    db(ax, 1.35, az + 0.09, 1.7, 0.34, 0.06, "#f8fafc", "#f8fafc", 1.9);
  }

  // Mid ring: the original seven towers plus three new blocks closing
  // the gaps, upgraded with rooftop gear and captured beacon material.
  for (const [x, z, w, h] of towers) {
    db(x, -0.5, z, w, h, w, DARK);
    db(x, -0.5 + h * 0.38, z, w + 0.08, 0.12, w + 0.08, CY, CY, 1.5);
    db(x, -0.5 + h * 0.68, z, w + 0.08, 0.12, w + 0.08, PK, PK, 1.5);
    const tip = db(x, -0.5 + h + 0.3, z, 0.3, 0.6, 0.3, PK, PK, 2.2);
    cityState.beaconMat = tip.material;
    db(x + w * 0.22, -0.5 + h, z - w * 0.2, 0.5, 0.34, 0.5, "#1c2542");
  }

  // Neon billboards on the faces that look over the board; the first
  // two flicker (rare cut-outs included) via the city-life loop. The
  // flickering panels carry unique emissive intensities so their
  // dmat cache keys never share a material with the tower bands.
  const signs = [[0, 2.2, 5.4, CY, 1.55, true], [1, 1.6, 3.9, PK, 1.6, true], [2, 3.0, 6.5, IN, 1.3, false], [4, 1.8, 4.2, CY, 1.35, false], [9, 1.4, 3.6, PK, 1.4, false]];
  for (const [ti, yb, ph, c, ei, flick] of signs) {
    const [x, z, w] = towers[ti];
    const len = Math.hypot(x, z) || 1;
    const nx = -x / len, nz = -z / len;
    const px = x + nx * (w / 2 + 0.1), pz = z + nz * (w / 2 + 0.1);
    const wide = Math.abs(nx) >= Math.abs(nz);
    const panel = db(px, yb, pz, wide ? 0.14 : 1.15, ph, wide ? 1.15 : 0.14, c, c, ei);
    if (flick) cityFlicker.push({ m: panel.material, base: ei, sp: 0.004 + ti * 0.0013, ph: ti * 1.7 });
    for (let k = 0; k < 3; k++) {  // glyph strips stacked down the face
      db(px + nx * 0.1, yb + ph * (0.2 + k * 0.27), pz + nz * 0.1,
         wide ? 0.06 : 0.55, 0.3, wide ? 0.55 : 0.06, "#f8fafc", "#f8fafc", 1.9);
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
      db(bx + (wide ? 0 : off), 1.1 + r2 * 0.52, bz + (wide ? off : 0),
         wide ? 0.1 : 0.5, 0.5, wide ? 0.5 : 0.1,
         on ? CY : "#101830", on ? CY : undefined, on ? 1.6 : 0);
    }
  }

  // Skybridges linking the back-row towers, under-glow included.
  db(-10.75, 5.0, -19.25, 5.3, 0.34, 0.9, DARK);
  db(-10.75, 4.86, -19.25, 5.3, 0.1, 0.94, CY, CY, 1.2);
  db(16.5, 4.2, -14.5, 4.4, 0.34, 0.9, DARK);
  db(16.5, 4.06, -14.5, 4.4, 0.1, 0.94, PK, PK, 1.2);

  // Street level: avenue from the board's back edge to the torii +
  // cross street, light dashes instanced into one draw call. The
  // avenue sits right of center (x=5.5) so the torii nears the camera
  // axis — see the torii comment for why that matters for framing.
  db(5.5, -0.5, -16.1, 2.3, 0.06, 13.8, ROAD);
  db(0, -0.5, -10.9, 43, 0.05, 1.7, ROAD);
  db(0, -0.5, 12.6, 31, 0.05, 1.7, ROAD);       // near-side cross street
  db(16.5, -0.5, -0.4, 1.9, 0.055, 26, ROAD);    // right-side avenue (reaches the near street)
  db(-12.9, -0.5, 0.85, 1.7, 0.055, 23.5, ROAD); // west street: completes the grid around the board
  const dashes = [];
  for (let z2 = -10.2; z2 > -22.4; z2 -= 1.5) dashes.push([5.5, z2, 0.16, 0.75]);
  for (let x2 = -20.5; x2 <= 20.5; x2 += 1.7) dashes.push([x2, -10.9, 0.8, 0.16]);
  for (let x2 = -14.5; x2 <= 14.5; x2 += 1.7) dashes.push([x2, 12.6, 0.8, 0.16]);
  for (let z2 = -9.6; z2 <= 11.8; z2 += 1.6) dashes.push([16.5, z2, 0.16, 0.75]);
  for (let z2 = -10.2; z2 <= 11.9; z2 += 1.6) dashes.push([-12.9, z2, 0.16, 0.75]);
  const dashMat = new THREE.MeshBasicMaterial({ color: CY, fog: false });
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
  for (const [vx, vz, c] of [[3.8, -12.3, CY], [7.2, -14.6, PK], [3.8, -17.2, PK], [7.2, -19.6, CY]]) {
    db(vx, -0.5, vz, 0.62, 0.95, 0.5, "#1a2340");
    db(vx + (vx < 5.5 ? 0.32 : -0.32), -0.36, vz, 0.05, 0.62, 0.36, c, c, 1.7);
  }
  for (const lx of [4.05, 6.95]) for (const lz of [-11.6, -15.4, -19.2]) {
    db(lx, -0.5, lz, 0.09, 1.75, 0.09, "#2a3352");
    db(lx, 1.25, lz, 0.24, 0.12, 0.24, CY, CY, 2.0);
  }
  for (const [lx2, lz2] of [[-2.5, 11.45], [9.5, 11.45], [2.5, 13.75], [-13.2, -2.5]]) {
    db(lx2, -0.5, lz2, 0.09, 1.75, 0.09, "#2a3352");
    db(lx2, 1.25, lz2, 0.24, 0.12, 0.24, CY, CY, 2.0);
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
  const pudMat = new THREE.MeshBasicMaterial({ fog: false });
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
  for (const [bx, bz, bw, wide, n, seed, lat] of [
    [-14.8, 4.4, 1.8, true, 3, 0, 0],
    [-15.3, -4.8, 2.0, true, 3, 1, 0],
    [13.4, -5.2, 1.9, true, 2, 2, 0],
    [-20.5, -9.5, 2, true, 5, 3, 0.95],
    [8.8, -14.5, 1.9, false, 3, 4, 0],
  ]) {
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
    [16.5, 4.9, -0.4, 26, Math.PI / 2],   // over right avenue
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

  // Construction crane on the east side — the city is always being
  // built. West placement projected above the frame top in every
  // camera state (dead draws); at this distance only geometry within
  // ~30 units keeps its top inside the frame. Jib leans over the
  // right avenue, hook and all.
  db(19.5, -0.5, -0.5, 0.28, 8, 0.28, "#1a2340");
  db(17.65, 7.5, -0.5, 3.7, 0.22, 0.26, "#1a2340");       // jib (-x)
  db(20.45, 7.3, -0.5, 1.7, 0.3, 0.3, "#1a2340");         // counter-jib (+x)
  db(21.1, 7.12, -0.5, 0.5, 0.46, 0.4, DARKER);           // counterweight
  db(19.75, 7.02, -0.5, 0.5, 0.42, 0.45, "#1a2340");      // cab
  db(16.6, 5.8, -0.5, 0.05, 1.7, 0.05, DARKER);           // hook cable
  db(16.6, 5.64, -0.5, 0.16, 0.16, 0.16, PK, PK, 1.8);    // hook light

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
  for (const [kx, kz, c] of [[-10.6, 9.6, CY], [-11.4, 10.7, PK], [-9.8, 11.1, CY]]) {
    db(kx, -0.5, kz, 0.7, 0.85, 0.55, DARK);
    db(kx + 0.36, -0.34, kz, 0.05, 0.55, 0.4, c, c, 1.7);
  }
  db(-10.8, -0.5, 10.1, 0.09, 1.6, 0.09, "#2a3352");
  db(-10.8, 1.1, 10.1, 0.22, 0.12, 0.22, CY, CY, 2.0);
}

