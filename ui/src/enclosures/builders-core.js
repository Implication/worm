// Hero-scale unorthodox CUBE3D enclosure builders (Set A):
// Sized for the 22x16x10 world volume so every theme transforms the cube into
// an unmistakable 3D architectural centerpiece while keeping the interior clear.
// - CYBER: Zero-G Magnetic Containment Trap (giant levitating emitters + twin rings + neon energy rails)
// - GARDEN: Suspended Koi Suiban & Torii Pavilion (heavy slate/vermillion basin + kintsugi eaves + lotus/lanterns)
// - VOLCANO: Basalt Organ-Pipe Foundry (massive stepped hex cliffs + iron kiln collar + roaring flame braziers)
// - ARCTIC: Glaciology Ice-Core Specimen Rig (heavy expedition gantry + orange bumpers + backlit depth boards)

/** @param {any} kit */
export function buildMagneticTrap(kit) {
  const { frame, spec, mat, octahedron, torus, box, cylinder, addShell, onUpdate } = kit;
  // Ultra-light energy field; 3D neon energy rails + giant corner emitters define the box.
  addShell({ boundaryOpacity: 0.018, edgeOpacity: 0.28 });

  const coreMat = mat({ color: "#67e8f9", emissive: "#22d3ee", emissiveIntensity: 1.15, roughness: 0.2, metalness: 0.7 }, "standard");
  const ringPinkMat = mat({ color: "#f472b6", emissive: "#ec4899", emissiveIntensity: 1.0, roughness: 0.25 }, "standard");
  const ringCyanMat = mat({ color: "#38bdf8", emissive: "#06b6d4", emissiveIntensity: 0.9, roughness: 0.25 }, "standard");
  const clawMat = mat({ color: "#0f172a", roughness: 0.45, metalness: 0.85 }, "standard");
  const railMat = mat({ color: spec.colors.edge, emissive: spec.colors.edge, emissiveIntensity: 0.95, transparent: true, opacity: 0.82, depthWrite: false }, "standard");

  // Glowing 3D energy-rail tubes along top and bottom perimeter (replaces faint 1px lines).
  for (const { tag, y } of [{ tag: "bot", y: 0.22 }, { tag: "top", y: frame.height + 0.12 }]) {
    box(`mag-rail-${tag}-n`, [frame.midX, y, frame.z0], [frame.width, 0.16, 0.16], railMat);
    box(`mag-rail-${tag}-s`, [frame.midX, y, frame.z1], [frame.width, 0.16, 0.16], railMat);
    box(`mag-rail-${tag}-w`, [frame.x0, y, frame.midZ], [0.16, 0.16, frame.depth], railMat);
    box(`mag-rail-${tag}-e`, [frame.x1, y, frame.midZ], [0.16, 0.16, frame.depth], railMat);
  }

  const nodes = [];
  const rings = [];
  const yLevels = [1.1, frame.height + 0.4];

  for (const c of frame.corners) {
    const ox = frame.midX + c.sx * (frame.halfW + 0.95);
    const oz = frame.midZ + c.sz * (frame.halfD + 0.95);

    // Heavy armored floor emitter projector pad + angled claw struts.
    box(`mag-pad-${c.index}`, [ox, 0.28, oz], [2.2, 0.56, 2.2], clawMat);
    cylinder(`mag-coil-base-${c.index}`, [ox, 0.68, oz], 0.82, 0.35, ringCyanMat);

    // Corner holographic L-claws gripping the cube without full vertical walls.
    for (const { tag, y } of [{ tag: "lo", y: 2.2 }, { tag: "hi", y: frame.height - 1.2 }]) {
      box(`mag-claw-${tag}-x-${c.index}`, [c.x - c.sx * 1.1, y, c.z], [2.2, 0.24, 0.28], clawMat);
      box(`mag-claw-${tag}-z-${c.index}`, [c.x, y, c.z - c.sz * 1.1], [0.28, 0.24, 2.2], clawMat);
    }

    for (let li = 0; li < yLevels.length; li++) {
      const y = yLevels[li];
      const tag = `mag-node-${c.index}-${li}`;
      const node = octahedron(tag, [ox, y, oz], [0.75, 1.05, 0.75], coreMat);
      const innerRing = torus(`${tag}-ring-a`, 1.35, 0.11, [ox, y, oz], ringPinkMat, [Math.PI * 0.35, 0, c.sx * 0.45], 8, 28);
      const outerRing = torus(`${tag}-ring-b`, 1.95, 0.08, [ox, y, oz], ringCyanMat, [-Math.PI * 0.28, 0.5, -c.sz * 0.35], 8, 32);
      nodes.push({ mesh: node, baseY: y, phase: c.index * 1.1 + li * 2.1 });
      rings.push(
        { mesh: innerRing, dir: (c.index + li) % 2 === 0 ? 1 : -1, speed: 1.25, phase: c.index * 0.7 },
        { mesh: outerRing, dir: (c.index + li) % 2 === 0 ? -1 : 1, speed: 0.75, phase: c.index * 1.3 },
      );
    }
  }

  onUpdate((ts) => {
    const t = ts * 0.0014;
    for (const n of nodes) {
      n.mesh.position.y = n.baseY + Math.sin(t + n.phase) * 0.24;
      n.mesh.rotation.y = t * 0.9 + n.phase;
    }
    for (const r of rings) {
      r.mesh.rotation.y = t * r.speed * r.dir + r.phase;
      r.mesh.rotation.x = Math.PI * 0.32 + Math.sin(t * 0.7 + r.phase) * 0.28;
    }
  });
}

/** @param {any} kit */
export function buildKoiSuiban(kit) {
  const { frame, mat, box, cylinder, sphere, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.036, edgeOpacity: 0.34 });

  const slateMat = mat({ color: "#27332f", roughness: 0.85, metalness: 0.1 }, "standard");
  const vermMat = mat({ color: "#d94336", emissive: "#7f1d1d", emissiveIntensity: 0.25, roughness: 0.45 }, "standard");
  const goldMat = mat({ color: "#f5b041", emissive: "#b45309", emissiveIntensity: 0.4, roughness: 0.28, metalness: 0.82 }, "standard");
  const cedarMat = mat({ color: "#5c3a28", roughness: 0.8 }, "standard");
  const padMat = mat({ color: "#3b8c5c", roughness: 0.6 }, "standard");
  const lotusMat = mat({ color: "#f9a8d4", emissive: "#ec4899", emissiveIntensity: 0.35, roughness: 0.4 }, "standard");
  const lanternMat = mat({ color: "#fef3c7", emissive: "#f59e0b", emissiveIntensity: 1.0, roughness: 0.3 }, "standard");

  // Chunky dark-slate suiban water basin + vermillion lacquer inlay strip around the floor perimeter.
  const rimH = 1.05;
  const rimT = 1.15;
  box("suiban-rim-n", [frame.midX, rimH * 0.5, frame.z0 - rimT * 0.5], [frame.width + rimT * 2, rimH, rimT], slateMat);
  box("suiban-rim-s", [frame.midX, rimH * 0.5, frame.z1 + rimT * 0.5], [frame.width + rimT * 2, rimH, rimT], slateMat);
  box("suiban-rim-w", [frame.x0 - rimT * 0.5, rimH * 0.5, frame.midZ], [rimT, rimH, frame.depth], slateMat);
  box("suiban-rim-e", [frame.x1 + rimT * 0.5, rimH * 0.5, frame.midZ], [rimT, rimH, frame.depth], slateMat);

  box("suiban-inlay-n", [frame.midX, rimH + 0.1, frame.z0 - rimT * 0.5], [frame.width + rimT * 2.05, 0.2, rimT + 0.12], vermMat);
  box("suiban-inlay-s", [frame.midX, rimH + 0.1, frame.z1 + rimT * 0.5], [frame.width + rimT * 2.05, 0.2, rimT + 0.12], vermMat);
  box("suiban-inlay-w", [frame.x0 - rimT * 0.5, rimH + 0.1, frame.midZ], [rimT + 0.12, 0.2, frame.depth], vermMat);
  box("suiban-inlay-e", [frame.x1 + rimT * 0.5, rimH + 0.1, frame.midZ], [rimT + 0.12, 0.2, frame.depth], vermMat);

  // Sculpted gold kintsugi corner brackets + vermillion torii-style overhanging top corner eaves + hanging lanterns.
  const lanterns = [];
  for (const c of frame.corners) {
    // Sweeping gold kintsugi L-braces at bottom and top.
    for (const { tag, y } of [{ tag: "bot", y: 1.35 }, { tag: "top", y: frame.height - 0.18 }]) {
      box(`kintsugi-${tag}-x-${c.index}`, [c.x - c.sx * 1.3, y, c.z], [2.8, 0.32, 0.36], goldMat);
      box(`kintsugi-${tag}-z-${c.index}`, [c.x, y, c.z - c.sz * 1.3], [0.36, 0.32, 2.8], goldMat);
      box(`kintsugi-${tag}-v-${c.index}`, [c.x, y + (tag === "bot" ? 1.15 : -1.15), c.z], [0.38, 2.3, 0.38], goldMat);
    }

    // Overhanging Japanese curved eave wings extending outward from top corners (center stays open).
    const ex = c.x + c.sx * 0.65;
    const ez = c.z + c.sz * 0.65;
    box(`suiban-eave-base-${c.index}`, [ex, frame.height + 0.32, ez], [3.2, 0.36, 3.2], cedarMat);
    box(`suiban-eave-cap-${c.index}`, [ex + c.sx * 0.2, frame.height + 0.68, ez + c.sz * 0.2], [3.7, 0.28, 3.7], vermMat);

    // Warm glowing chochin lantern hanging outside each corner eave.
    const lx = c.x + c.sx * 1.65;
    const lz = c.z + c.sz * 1.65;
    cylinder(`suiban-lantern-cord-${c.index}`, [lx, frame.height - 0.55, lz], 0.05, 1.4, cedarMat);
    const lantern = cylinder(`suiban-lantern-${c.index}`, [lx, frame.height - 1.55, lz], 0.52, 1.05, lanternMat);
    cylinder(`suiban-lantern-cap-${c.index}`, [lx, frame.height - 1.0, lz], 0.58, 0.16, cedarMat);
    lanterns.push({ mesh: lantern, baseX: lx, phase: c.index * 1.4 });
  }

  // Hero-sized floating lily pads + pink lotus blossoms clustered on the top water corners.
  const floaters = [];
  for (const c of frame.corners) {
    const px = c.x - c.sx * 2.4;
    const pz = c.z - c.sz * 2.1;
    const pad = cylinder(`suiban-pad-lg-${c.index}`, [px, frame.height + 0.06, pz], 1.55, 0.1, padMat);
    const padSm = cylinder(`suiban-pad-sm-${c.index}`, [px - c.sx * 1.7, frame.height + 0.06, pz + c.sz * 0.6], 0.95, 0.08, padMat);
    const lotus = sphere(`suiban-lotus-${c.index}`, [px, frame.height + 0.34, pz], [0.68, 0.42, 0.68], lotusMat);
    floaters.push(
      { mesh: pad, baseX: px, baseZ: pz, baseY: frame.height + 0.06, phase: c.index * 1.3, drift: 0.25 },
      { mesh: padSm, baseX: px - c.sx * 1.7, baseZ: pz + c.sz * 0.6, baseY: frame.height + 0.06, phase: c.index * 1.3 + 0.9, drift: 0.2 },
      { mesh: lotus, baseX: px, baseZ: pz, baseY: frame.height + 0.34, phase: c.index * 1.3, drift: 0.25 },
    );
  }

  onUpdate((ts) => {
    const t = ts * 0.001;
    for (const f of floaters) {
      f.mesh.position.x = f.baseX + Math.sin(t * 0.7 + f.phase) * f.drift;
      f.mesh.position.z = f.baseZ + Math.cos(t * 0.6 + f.phase) * f.drift;
      f.mesh.position.y = f.baseY + Math.sin(t * 1.4 + f.phase) * 0.05;
    }
    for (const l of lanterns) {
      l.mesh.position.x = l.baseX + Math.sin(t * 1.2 + l.phase) * 0.08;
    }
  });
}

/** @param {any} kit */
export function buildBasaltKiln(kit) {
  const { frame, spec, mat, hexColumn, box, octahedron, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.028, edgeOpacity: 0.38 });

  const basaltMat = mat({ color: "#272128", roughness: 0.92, metalness: 0.14 }, "standard");
  const ironMat = mat({ color: "#3f3438", roughness: 0.5, metalness: 0.78 }, "standard");
  const magmaMat = mat({ color: "#fb923c", emissive: "#f97316", emissiveIntensity: 1.25, roughness: 0.25 }, "standard");
  const flameMat = mat({ color: "#fde047", emissive: "#f59e0b", emissiveIntensity: 1.35, roughness: 0.2 }, "standard");

  // Massive Giant's-Causeway hexagonal basalt organ-pipe cliffs clustered at all 4 outer corners.
  const clusterOffsets = [
    [0.55, 0.55, 1.05, 1.12],
    [1.75, 0.35, 0.88, 0.78],
    [0.35, 1.75, 0.86, 0.64],
    [1.6, 1.55, 0.76, 0.44],
    [2.65, 0.85, 0.65, 0.3],
  ];
  const braziers = [];

  for (const c of frame.corners) {
    clusterOffsets.forEach(([ox, oz, rad, hFrac], idx) => {
      const h = frame.height * hFrac;
      const x = c.x + c.sx * ox;
      const z = c.z + c.sz * oz;
      hexColumn(`basalt-${c.index}-${idx}`, [x, h * 0.5, z], rad, h, basaltMat);
    });

    // Glowing molten magma vein embedded along the inner corner face.
    box(`kiln-vein-${c.index}`, [c.x + c.sx * 0.12, frame.height * 0.52, c.z + c.sz * 0.12], [0.28, frame.height * 0.96, 0.28], magmaMat);

    // Iron brazier basket + roaring animated flame core atop the tallest corner basalt spire.
    const bx = c.x + c.sx * 0.55;
    const bz = c.z + c.sz * 0.55;
    const topY = frame.height * 1.12;
    hexColumn(`kiln-brazier-cup-${c.index}`, [bx, topY + 0.35, bz], 1.15, 0.7, ironMat);
    const flame = octahedron(`kiln-flame-${c.index}`, [bx, topY + 1.25, bz], [0.82, 1.35, 0.82], flameMat);
    braziers.push({ mesh: flame, baseY: topY + 1.25, phase: c.index * 1.5 });
  }

  // Heavy wrought-iron top annealing girder collar + glowing floor caldera hearth seams.
  const collarY = frame.height + 0.25;
  box("kiln-collar-n", [frame.midX, collarY, frame.z0 - 0.15], [frame.width + 1.4, 0.45, 0.45], ironMat);
  box("kiln-collar-s", [frame.midX, collarY, frame.z1 + 0.15], [frame.width + 1.4, 0.45, 0.45], ironMat);
  box("kiln-collar-w", [frame.x0 - 0.15, collarY, frame.midZ], [0.45, 0.45, frame.depth + 1.4], ironMat);
  box("kiln-collar-e", [frame.x1 + 0.15, collarY, frame.midZ], [0.45, 0.45, frame.depth + 1.4], ironMat);

  box("kiln-hearth-n", [frame.midX, 0.16, frame.z0 - 0.2], [frame.width + 0.8, 0.24, 0.32], magmaMat);
  box("kiln-hearth-s", [frame.midX, 0.16, frame.z1 + 0.2], [frame.width + 0.8, 0.24, 0.32], magmaMat);
  box("kiln-hearth-w", [frame.x0 - 0.2, 0.16, frame.midZ], [0.32, 0.24, frame.depth + 0.8], magmaMat);
  box("kiln-hearth-e", [frame.x1 + 0.2, 0.16, frame.midZ], [0.32, 0.24, frame.depth + 0.8], magmaMat);

  onUpdate((ts) => {
    const t = ts * 0.0028;
    for (const b of braziers) {
      const s = 0.88 + Math.sin(t + b.phase) * 0.2;
      b.mesh.scale.set(0.82 * s, 1.35 * (0.9 + Math.cos(t * 1.3 + b.phase) * 0.22), 0.82 * s);
      b.mesh.position.y = b.baseY + Math.sin(t * 1.5 + b.phase) * 0.14;
      b.mesh.rotation.y = t * 0.6 + b.phase;
    }
  });
}

/** @param {any} kit */
export function buildIceCoreRig(kit) {
  const { frame, mat, box, cylinder, cone, sphere, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.045, edgeOpacity: 0.42 });

  const steelMat = mat({ color: "#cbd5e1", roughness: 0.32, metalness: 0.8 }, "standard");
  const darkSteelMat = mat({ color: "#475569", roughness: 0.5, metalness: 0.72 }, "standard");
  const hazardMat = mat({ color: "#f97316", emissive: "#ea580c", emissiveIntensity: 0.35, roughness: 0.4 }, "standard");
  const iceShardMat = mat({ color: "#bae6fd", emissive: "#38bdf8", emissiveIntensity: 0.3, transparent: true, opacity: 0.72, depthWrite: false }, "standard");
  const tickMat = mat({ color: "#38bdf8", emissive: "#0ea5e9", emissiveIntensity: 0.95 }, "standard");
  const beaconMat = mat({ color: "#e0f2fe", emissive: "#0ea5e9", emissiveIntensity: 1.3 }, "standard");

  // Chunky brushed-steel expedition gantry frames clamping bottom & top perimeter.
  for (const { tag, y } of [{ tag: "bot", y: 0.32 }, { tag: "top", y: frame.height + 0.24 }]) {
    box(`caliper-${tag}-n`, [frame.midX, y, frame.z0 - 0.38], [frame.width + 1.8, 0.46, 0.52], steelMat);
    box(`caliper-${tag}-s`, [frame.midX, y, frame.z1 + 0.38], [frame.width + 1.8, 0.46, 0.52], steelMat);
    box(`caliper-${tag}-w`, [frame.x0 - 0.38, y, frame.midZ], [0.52, 0.46, frame.depth + 1.8], steelMat);
    box(`caliper-${tag}-e`, [frame.x1 + 0.38, y, frame.midZ], [0.52, 0.46, frame.depth + 1.8], steelMat);
  }

  const beacons = [];
  for (const c of frame.corners) {
    const rx = c.x + c.sx * 0.42;
    const rz = c.z + c.sz * 0.42;

    // Twin steel stanchion rails + chunky hi-vis expedition-orange corner bumpers.
    cylinder(`icecore-rail-a-${c.index}`, [rx, frame.height * 0.5, rz], 0.26, frame.height + 0.8, steelMat);
    box(`icecore-bumper-bot-${c.index}`, [rx, 0.45, rz], [1.45, 0.9, 1.45], hazardMat);
    box(`icecore-bumper-top-${c.index}`, [rx, frame.height + 0.32, rz], [1.45, 0.78, 1.45], hazardMat);

    // Backlit depth-age ruler board mounted on the outer corner with glowing cyan layer bars.
    box(`icecore-board-${c.index}`, [rx + c.sx * 0.36, frame.height * 0.5, rz], [0.16, frame.height - 1.2, 0.65], darkSteelMat);
    for (let y = 2; y < frame.height; y += 2) {
      box(`icecore-tick-${c.index}-${y}`, [rx + c.sx * 0.48, y, rz], [0.14, 0.16, 0.82], tickMat);
    }

    // Translucent glacier ice crystal spire + pulsing polar expedition beacon atop each corner.
    cone(`icecore-shard-${c.index}`, [rx - c.sx * 0.65, frame.height + 1.35, rz - c.sz * 0.65], [0.75, 2.2, 0.75], iceShardMat);
    const beacon = sphere(`icecore-beacon-${c.index}`, [rx, frame.height + 1.05, rz], [0.34, 0.34, 0.34], beaconMat);
    beacons.push({ mesh: beacon, phase: c.index * 1.6 });
  }

  onUpdate((ts) => {
    const t = ts * 0.0035;
    for (const b of beacons) {
      const pulse = 0.82 + Math.max(0, Math.sin(t + b.phase)) * 0.52;
      b.mesh.scale.setScalar(0.34 * pulse);
    }
  });
}
