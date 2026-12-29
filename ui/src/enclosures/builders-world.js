// Unorthodox CUBE3D enclosure builders (Set B):
// - DESERT: Brass Orrery & Astrolabe Sundial (precessing meridian rings + gnomon needles)
// - DUSK: Twilight Firefly Apothecary Jar (cork/brass collar + swaying star charms)
// - CHRISTMAS: Cubic Mantelpiece Snow-Globe (mahogany music-box base + turning brass key + fairy lights)
// - DEFAULT: Chamfered Arena Prism fallback

/** @param {any} kit */
export function buildBrassOrrery(kit) {
  const { frame, spec, mat, torus, box, cone, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.032, edgeOpacity: 0.44 });

  const brassMat = mat({ color: "#d4a24c", emissive: "#78350f", emissiveIntensity: 0.16, roughness: 0.3, metalness: 0.86 }, "standard");
  const stoneMat = mat({ color: "#b68b56", roughness: 0.88, metalness: 0.05 }, "standard");
  const tealMat = mat({ color: spec.colors.plumb, emissive: spec.colors.plumb, emissiveIntensity: 0.35, roughness: 0.35 }, "standard");

  // Two large tilted brass meridian rings orbiting outside the cube footprint.
  const outerR = Math.hypot(frame.halfW, frame.halfD) + 1.05;
  const ringA = torus("orrery-ring-a", outerR, 0.12, [frame.midX, frame.height * 0.5, frame.midZ], brassMat, [0.42, 0, 0.18], 8, 48);
  const ringB = torus("orrery-ring-b", outerR + 0.55, 0.09, [frame.midX, frame.height * 0.5, frame.midZ], brassMat, [-0.52, 0.6, -0.24], 8, 48);

  // Sandstone plinth brackets + inward-pointing brass gnomon needles at the 4 corners.
  for (const c of frame.corners) {
    const px = c.x + c.sx * 0.25;
    const pz = c.z + c.sz * 0.25;
    box(`orrery-plinth-${c.index}`, [px, 0.22, pz], [0.75, 0.44, 0.75], stoneMat);
    cone(`orrery-gnomon-${c.index}`, [px, 0.95, pz], [0.16, 1.05, 0.16], brassMat);
    box(`orrery-jewel-${c.index}`, [px, frame.height + 0.08, pz], [0.22, 0.22, 0.22], tealMat, [0.6, 0.7, 0]);
  }

  onUpdate((ts) => {
    const t = ts * 0.00035;
    ringA.rotation.y = t;
    ringB.rotation.y = -t * 0.72 + 0.6;
  });
}

/** @param {any} kit */
export function buildFireflyJar(kit) {
  const { frame, spec, mat, box, cylinder, octahedron, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.042, edgeOpacity: 0.48 });

  const brassMat = mat({ color: "#b58d5b", roughness: 0.38, metalness: 0.75 }, "standard");
  const corkMat = mat({ color: "#7c5840", roughness: 0.92, metalness: 0.04 }, "standard");
  const charmMat = mat({ color: spec.colors.accent, emissive: spec.colors.accent, emissiveIntensity: 0.85, roughness: 0.25 }, "standard");
  const cordMat = mat({ color: "#d8b4fe", transparent: true, opacity: 0.55, depthWrite: false });

  // Open cork-and-brass apothecary collar hugging the top perimeter (center stays open).
  const topY = frame.height + 0.18;
  const lipT = 0.46;
  box("jar-collar-n", [frame.midX, topY, frame.z0 - lipT * 0.35], [frame.width + lipT * 1.4, 0.32, lipT], corkMat);
  box("jar-collar-s", [frame.midX, topY, frame.z1 + lipT * 0.35], [frame.width + lipT * 1.4, 0.32, lipT], corkMat);
  box("jar-collar-w", [frame.x0 - lipT * 0.35, topY, frame.midZ], [lipT, 0.32, frame.depth + lipT * 0.6], corkMat);
  box("jar-collar-e", [frame.x1 + lipT * 0.35, topY, frame.midZ], [lipT, 0.32, frame.depth + lipT * 0.6], corkMat);

  // Brass neck band just below the cork collar.
  const bandY = frame.height - 0.02;
  box("jar-band-n", [frame.midX, bandY, frame.z0 - 0.06], [frame.width + 0.24, 0.12, 0.14], brassMat);
  box("jar-band-s", [frame.midX, bandY, frame.z1 + 0.06], [frame.width + 0.24, 0.12, 0.14], brassMat);
  box("jar-band-w", [frame.x0 - 0.06, bandY, frame.midZ], [0.14, 0.12, frame.depth + 0.24], brassMat);
  box("jar-band-e", [frame.x1 + 0.06, bandY, frame.midZ], [0.14, 0.12, frame.depth + 0.24], brassMat);

  // Brass corner clasps + swaying paper-star firefly charms outside the upper corners.
  const charms = [];
  for (const c of frame.corners) {
    box(`jar-clasp-bot-${c.index}`, [c.x, 0.14, c.z], [0.34, 0.28, 0.34], brassMat);
    const hx = c.x + c.sx * 0.55;
    const hz = c.z + c.sz * 0.55;
    box(`jar-hook-${c.index}`, [c.x + c.sx * 0.28, topY, c.z + c.sz * 0.28], [0.52, 0.06, 0.06], brassMat, [0, c.sx * c.sz * 0.78, 0]);
    const dropLen = 1.45 + (c.index % 2) * 0.45;
    const cord = cylinder(`jar-cord-${c.index}`, [hx, topY - dropLen * 0.5, hz], 0.02, dropLen, cordMat);
    const star = octahedron(`jar-star-${c.index}`, [hx, topY - dropLen - 0.22, hz], [0.24, 0.34, 0.24], charmMat);
    charms.push({ cord, star, baseX: hx, baseZ: hz, phase: c.index * 1.4 });
  }

  onUpdate((ts) => {
    const t = ts * 0.0016;
    for (const ch of charms) {
      const sway = Math.sin(t + ch.phase) * 0.12;
      ch.star.position.x = ch.baseX + sway;
      ch.star.rotation.y = t * 0.9 + ch.phase;
      ch.cord.position.x = ch.baseX + sway * 0.5;
    }
  });
}

/** @param {any} kit */
export function buildSnowGlobe(kit) {
  const { THREE, frame, spec, mat, box, cylinder, sphere, torus, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.038, edgeOpacity: 0.46 });

  const woodMat = mat({ color: "#5c2c1d", roughness: 0.62, metalness: 0.12 }, "standard");
  const brassMat = mat({ color: "#eab308", emissive: "#854d0e", emissiveIntensity: 0.22, roughness: 0.28, metalness: 0.85 }, "standard");
  const snowMat = mat({ color: "#f8fafc", roughness: 0.9 }, "standard");
  const bulbWarmMat = mat({ color: "#fde047", emissive: "#fbbf24", emissiveIntensity: 0.95 }, "standard");
  const bulbRedMat = mat({ color: "#ef4444", emissive: "#dc2626", emissiveIntensity: 0.85 }, "standard");
  const bulbGreenMat = mat({ color: "#22c55e", emissive: "#16a34a", emissiveIntensity: 0.85 }, "standard");
  const bulbMats = [bulbWarmMat, bulbRedMat, bulbGreenMat];

  // Turned mahogany & brass music-box pedestal skirt wrapping the outer base.
  const baseH = 0.42;
  const skirtT = 0.55;
  box("globe-base-n", [frame.midX, baseH * 0.5, frame.z0 - skirtT * 0.5], [frame.width + skirtT * 2, baseH, skirtT], woodMat);
  box("globe-base-s", [frame.midX, baseH * 0.5, frame.z1 + skirtT * 0.5], [frame.width + skirtT * 2, baseH, skirtT], woodMat);
  box("globe-base-w", [frame.x0 - skirtT * 0.5, baseH * 0.5, frame.midZ], [skirtT, baseH, frame.depth], woodMat);
  box("globe-base-e", [frame.x1 + skirtT * 0.5, baseH * 0.5, frame.midZ], [skirtT, baseH, frame.depth], woodMat);
  // Brass trim strip atop the mahogany base.
  box("globe-trim-n", [frame.midX, baseH + 0.05, frame.z0 - 0.22], [frame.width + 0.8, 0.08, 0.12], brassMat);
  box("globe-trim-s", [frame.midX, baseH + 0.05, frame.z1 + 0.22], [frame.width + 0.8, 0.08, 0.12], brassMat);

  // Brass-beaded corner rods + snow-flocked top corner caps.
  for (const c of frame.corners) {
    cylinder(`globe-rod-${c.index}`, [c.x, frame.height * 0.5, c.z], 0.08, frame.height, brassMat);
    sphere(`globe-snowcap-${c.index}`, [c.x, frame.height + 0.12, c.z], [0.42, 0.22, 0.42], snowMat);
  }

  // Slowly turning brass wind-up key protruding from the front-right pedestal flank.
  const keyGroup = new THREE.Group();
  keyGroup.name = "globe-windup-key";
  keyGroup.position.set(frame.x1 + skirtT + 0.12, baseH * 0.52, frame.midZ + frame.halfD * 0.45);
  kit.group.add(keyGroup);
  cylinder("globe-key-shaft", [0.22, 0, 0], 0.06, 0.55, brassMat, [0, 0, Math.PI * 0.5], keyGroup);
  torus("globe-key-loop-a", 0.24, 0.055, [0.55, 0.16, 0], brassMat, [0, Math.PI * 0.5, 0], 6, 16, keyGroup);
  torus("globe-key-loop-b", 0.24, 0.055, [0.55, -0.16, 0], brassMat, [0, Math.PI * 0.5, 0], 6, 16, keyGroup);

  // Outer top-eave fairy-light bulbs (cleanly along the rim, never blocking interior).
  const bulbs = [];
  const countX = 7;
  for (let i = 1; i < countX; i++) {
    const t = i / countX;
    const x = frame.x0 + t * frame.width;
    const sag = Math.sin(t * Math.PI) * 0.22;
    const bN = sphere(`globe-bulb-n-${i}`, [x, frame.height - sag, frame.z0 - 0.14], [0.11, 0.11, 0.11], bulbMats[i % 3]);
    const bS = sphere(`globe-bulb-s-${i}`, [x, frame.height - sag, frame.z1 + 0.14], [0.11, 0.11, 0.11], bulbMats[(i + 1) % 3]);
    bulbs.push({ mesh: bN, phase: i * 0.8 }, { mesh: bS, phase: i * 0.8 + 1.5 });
  }

  onUpdate((ts) => {
    keyGroup.rotation.x = ts * 0.0012;
    const t = ts * 0.0032;
    for (const b of bulbs) {
      const s = 0.82 + Math.sin(t + b.phase) * 0.24;
      b.mesh.scale.setScalar(0.11 * s);
    }
  });
}

/** @param {any} kit */
export function buildArenaPrism(kit) {
  const { frame, spec, mat, cylinder, addShell } = kit;
  addShell({ boundaryOpacity: 0.045, edgeOpacity: 0.55 });
  const postMat = mat({ color: spec.colors.corner, transparent: true, opacity: 0.72, depthWrite: false });
  for (const c of frame.corners) {
    cylinder(`prism-post-${c.index}`, [c.x, frame.height * 0.5, c.z], 0.11, frame.height + 0.2, postMat);
  }
}
