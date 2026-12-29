// Unorthodox CUBE3D enclosure builders (Set A):
// - CYBER: Zero-G Magnetic Containment Trap (floating corner emitters + rotating rings)
// - GARDEN: Suspended Koi Suiban Aquarium (kintsugi stone basin + drifting lily pads/petals)
// - VOLCANO: Basalt Organ-Pipe Foundry (stepped hexagonal basalt clusters + ember braziers)
// - ARCTIC: Glaciology Ice-Core Specimen Chamber (expedition calipers + depth ticks + beacons)

/** @param {any} kit */
export function buildMagneticTrap(kit) {
  const { frame, spec, mat, octahedron, torus, box, lineBox, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.032, edgeOpacity: 0.42 });

  const coreMat = mat({ color: spec.colors.edge, emissive: spec.colors.edge, emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.7 }, "standard");
  const ringMat = mat({ color: spec.colors.corner, emissive: spec.colors.corner, emissiveIntensity: 0.4, transparent: true, opacity: 0.82, depthWrite: false });
  const fieldMat = mat({ color: spec.colors.accent, transparent: true, opacity: 0.34, depthWrite: false }, "line");

  const nodes = [];
  const rings = [];
  const yLevels = [0.42, frame.height + 0.18];

  for (const c of frame.corners) {
    const ox = frame.midX + c.sx * (frame.halfW + 0.38);
    const oz = frame.midZ + c.sz * (frame.halfD + 0.38);
    for (let li = 0; li < yLevels.length; li++) {
      const y = yLevels[li];
      const tag = `mag-node-${c.index}-${li}`;
      const node = octahedron(tag, [ox, y, oz], [0.32, 0.42, 0.32], coreMat);
      const ring = torus(`${tag}-ring`, 0.56, 0.045, [ox, y, oz], ringMat, [Math.PI * 0.32, 0, c.sx * 0.4]);
      nodes.push({ mesh: node, baseY: y, phase: c.index * 1.1 + li * 2.1 });
      rings.push({ mesh: ring, dir: (c.index + li) % 2 === 0 ? 1 : -1, phase: c.index * 0.7 });
    }
  }

  // Mid-altitude containment field ticks (floating brackets at each corner, no full pillars).
  for (const y of [frame.height * 0.33, frame.height * 0.67]) {
    lineBox(`mag-field-plane-${y.toFixed(1)}`, [frame.midX, y, frame.midZ], [frame.width + 0.14, 0.03, frame.depth + 0.14], fieldMat);
  }
  // Subtle emitter anchor pads on floor corners.
  const padMat = mat({ color: "#1e293b", roughness: 0.6, metalness: 0.5 }, "standard");
  for (const c of frame.corners) {
    box(`mag-pad-${c.index}`, [frame.midX + c.sx * (frame.halfW + 0.38), 0.05, frame.midZ + c.sz * (frame.halfD + 0.38)], [0.72, 0.1, 0.72], padMat);
  }

  onUpdate((ts) => {
    const t = ts * 0.0014;
    for (const n of nodes) {
      n.mesh.position.y = n.baseY + Math.sin(t + n.phase) * 0.1;
      n.mesh.rotation.y = t * 0.8 + n.phase;
    }
    for (const r of rings) {
      r.mesh.rotation.y = t * 1.1 * r.dir + r.phase;
      r.mesh.rotation.x = Math.PI * 0.32 + Math.sin(t * 0.7 + r.phase) * 0.18;
    }
  });
}

/** @param {any} kit */
export function buildKoiSuiban(kit) {
  const { frame, spec, mat, box, cylinder, sphere, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.042, edgeOpacity: 0.45 });

  const slateMat = mat({ color: "#2c3532", roughness: 0.85, metalness: 0.08 }, "standard");
  const goldMat = mat({ color: "#f5b041", emissive: "#b45309", emissiveIntensity: 0.25, roughness: 0.32, metalness: 0.82 }, "standard");
  const padMat = mat({ color: "#3d7a5a", roughness: 0.65 }, "standard");
  const petalMat = mat({ color: spec.colors.accent, transparent: true, opacity: 0.88, depthWrite: false });

  // Shallow dark-slate suiban tray framing the outer base perimeter.
  const rimH = 0.28;
  const rimT = 0.36;
  box("suiban-rim-n", [frame.midX, rimH * 0.5, frame.z0 - rimT * 0.5], [frame.width + rimT * 2, rimH, rimT], slateMat);
  box("suiban-rim-s", [frame.midX, rimH * 0.5, frame.z1 + rimT * 0.5], [frame.width + rimT * 2, rimH, rimT], slateMat);
  box("suiban-rim-w", [frame.x0 - rimT * 0.5, rimH * 0.5, frame.midZ], [rimT, rimH, frame.depth], slateMat);
  box("suiban-rim-e", [frame.x1 + rimT * 0.5, rimH * 0.5, frame.midZ], [rimT, rimH, frame.depth], slateMat);

  // Kintsugi gold-veined corner clasps at bottom and top (open glass walls between).
  for (const c of frame.corners) {
    for (const { tag, y } of [{ tag: "bot", y: 0.36 }, { tag: "top", y: frame.height - 0.14 }]) {
      box(`kintsugi-${tag}-x-${c.index}`, [c.x - c.sx * 0.45, y, c.z], [1.1, 0.12, 0.16], goldMat);
      box(`kintsugi-${tag}-z-${c.index}`, [c.x, y, c.z - c.sz * 0.45], [0.16, 0.12, 1.1], goldMat);
      box(`kintsugi-${tag}-v-${c.index}`, [c.x, y + (tag === "bot" ? 0.45 : -0.45), c.z], [0.16, 0.9, 0.16], goldMat);
    }
  }

  // Floating lily pads and sakura petals tucked near the top water surface margins.
  const floaters = [];
  const padSpecs = [
    [-frame.halfW + 1.5, -frame.halfD + 1.3, 0.65],
    [frame.halfW - 1.4, -frame.halfD + 1.5, 0.55],
    [-frame.halfW + 1.3, frame.halfD - 1.4, 0.58],
    [frame.halfW - 1.6, frame.halfD - 1.2, 0.62],
    [frame.halfW - 2.6, -frame.halfD + 1.0, 0.4],
    [-frame.halfW + 2.5, frame.halfD - 1.0, 0.42],
  ];
  padSpecs.forEach(([dx, dz, rad], i) => {
    const pad = cylinder(`suiban-pad-${i}`, [frame.midX + dx, frame.height + 0.03, frame.midZ + dz], rad, 0.04, padMat);
    floaters.push({ mesh: pad, baseX: frame.midX + dx, baseZ: frame.midZ + dz, baseY: frame.height + 0.03, phase: i * 1.3, drift: 0.14 });
  });
  for (let i = 0; i < 8; i++) {
    const c = frame.corners[i % 4];
    const px = c.x - c.sx * (0.9 + (i % 3) * 0.75);
    const pz = c.z - c.sz * (0.8 + ((i + 1) % 3) * 0.65);
    const petal = sphere(`suiban-petal-${i}`, [px, frame.height + 0.07, pz], [0.18, 0.03, 0.12], petalMat);
    floaters.push({ mesh: petal, baseX: px, baseZ: pz, baseY: frame.height + 0.07, phase: i * 0.9, drift: 0.22 });
  }

  onUpdate((ts) => {
    const t = ts * 0.001;
    for (const f of floaters) {
      f.mesh.position.x = f.baseX + Math.sin(t * 0.7 + f.phase) * f.drift;
      f.mesh.position.z = f.baseZ + Math.cos(t * 0.6 + f.phase) * f.drift;
      f.mesh.position.y = f.baseY + Math.sin(t * 1.4 + f.phase) * 0.025;
    }
  });
}

/** @param {any} kit */
export function buildBasaltKiln(kit) {
  const { frame, spec, mat, hexColumn, box, octahedron, lineBox, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.038, edgeOpacity: 0.52 });

  const basaltMat = mat({ color: "#2b252c", roughness: 0.92, metalness: 0.12 }, "standard");
  const ironMat = mat({ color: "#43383b", roughness: 0.55, metalness: 0.72 }, "standard");
  const emberMat = mat({ color: spec.colors.accent, emissive: spec.colors.edge, emissiveIntensity: 0.85, roughness: 0.3 }, "standard");
  const seamMat = mat({ color: spec.colors.edge, transparent: true, opacity: 0.72, depthWrite: false }, "line");

  // Stepped Giant's-Causeway basalt organ-pipe clusters at each outer corner.
  const clusterOffsets = [
    [0.24, 0.24, 0.38, 1.04],
    [0.72, 0.18, 0.3, 0.68],
    [0.18, 0.72, 0.28, 0.52],
    [0.64, 0.64, 0.24, 0.34],
  ];
  const braziers = [];

  for (const c of frame.corners) {
    clusterOffsets.forEach(([ox, oz, rad, hFrac], idx) => {
      const h = frame.height * hFrac;
      const x = c.x + c.sx * ox;
      const z = c.z + c.sz * oz;
      hexColumn(`basalt-${c.index}-${idx}`, [x, h * 0.5, z], rad, h, basaltMat);
    });
    // Glowing ember brazier perched atop the tallest corner basalt column.
    const bx = c.x + c.sx * 0.24;
    const bz = c.z + c.sz * 0.24;
    const ember = octahedron(`kiln-ember-${c.index}`, [bx, frame.height * 1.04 + 0.36, bz], [0.28, 0.36, 0.28], emberMat);
    braziers.push({ mesh: ember, phase: c.index * 1.5 });
  }

  // Open wrought-iron annealing collar along the top perimeter + magma base seam.
  const collarY = frame.height + 0.08;
  box("kiln-collar-n", [frame.midX, collarY, frame.z0], [frame.width + 0.5, 0.14, 0.16], ironMat);
  box("kiln-collar-s", [frame.midX, collarY, frame.z1], [frame.width + 0.5, 0.14, 0.16], ironMat);
  box("kiln-collar-w", [frame.x0, collarY, frame.midZ], [0.16, 0.14, frame.depth + 0.5], ironMat);
  box("kiln-collar-e", [frame.x1, collarY, frame.midZ], [0.16, 0.14, frame.depth + 0.5], ironMat);
  lineBox("kiln-magma-seam", [frame.midX, 0.1, frame.midZ], [frame.width + 0.12, 0.06, frame.depth + 0.12], seamMat);

  onUpdate((ts) => {
    const t = ts * 0.0022;
    for (const b of braziers) {
      const s = 0.92 + Math.sin(t + b.phase) * 0.14;
      b.mesh.scale.set(0.28 * s, 0.36 * s, 0.28 * s);
      b.mesh.rotation.y = t * 0.5 + b.phase;
    }
  });
}

/** @param {any} kit */
export function buildIceCoreRig(kit) {
  const { frame, spec, mat, box, cylinder, sphere, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.052, edgeOpacity: 0.56 });

  const alumMat = mat({ color: "#cbd5e1", roughness: 0.35, metalness: 0.78 }, "standard");
  const hazardMat = mat({ color: "#f97316", emissive: "#c2410c", emissiveIntensity: 0.2, roughness: 0.45 }, "standard");
  const tickMat = mat({ color: spec.colors.edge, transparent: true, opacity: 0.78, depthWrite: false });
  const beaconMat = mat({ color: "#38bdf8", emissive: "#0ea5e9", emissiveIntensity: 0.9 }, "standard");

  // Top and bottom brushed-aluminum expedition caliper frames.
  for (const { tag, y } of [{ tag: "bot", y: 0.1 }, { tag: "top", y: frame.height + 0.06 }]) {
    box(`caliper-${tag}-n`, [frame.midX, y, frame.z0 - 0.12], [frame.width + 0.6, 0.14, 0.18], alumMat);
    box(`caliper-${tag}-s`, [frame.midX, y, frame.z1 + 0.12], [frame.width + 0.6, 0.14, 0.18], alumMat);
    box(`caliper-${tag}-w`, [frame.x0 - 0.12, y, frame.midZ], [0.18, 0.14, frame.depth + 0.6], alumMat);
    box(`caliper-${tag}-e`, [frame.x1 + 0.12, y, frame.midZ], [0.18, 0.14, frame.depth + 0.6], alumMat);
  }

  // Slender aluminum corner rails, hi-vis orange bumpers, depth-age ticks, and polar beacons.
  const beacons = [];
  for (const c of frame.corners) {
    const rx = c.x + c.sx * 0.14;
    const rz = c.z + c.sz * 0.14;
    cylinder(`icecore-rail-${c.index}`, [rx, frame.height * 0.5, rz], 0.09, frame.height + 0.24, alumMat);
    box(`icecore-bumper-bot-${c.index}`, [rx, 0.14, rz], [0.46, 0.26, 0.46], hazardMat);
    box(`icecore-bumper-top-${c.index}`, [rx, frame.height + 0.08, rz], [0.46, 0.24, 0.46], hazardMat);

    // Depth-age graduation ticks every 2 layers along the vertical rail.
    for (let y = 2; y < frame.height; y += 2) {
      box(`icecore-tick-${c.index}-${y}`, [rx - c.sx * 0.16, y, rz], [0.24, 0.04, 0.05], tickMat);
    }

    const beacon = sphere(`icecore-beacon-${c.index}`, [rx, frame.height + 0.32, rz], [0.11, 0.11, 0.11], beaconMat);
    beacons.push({ mesh: beacon, phase: c.index * 1.6 });
  }

  onUpdate((ts) => {
    const t = ts * 0.003;
    for (const b of beacons) {
      const pulse = 0.85 + Math.max(0, Math.sin(t + b.phase)) * 0.45;
      b.mesh.scale.setScalar(0.11 * pulse);
    }
  });
}
