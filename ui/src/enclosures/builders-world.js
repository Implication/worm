// Hero-scale unorthodox CUBE3D enclosure builders (Set B):
// - DESERT: Monumental Brass Orrery & Astrolabe (massive rotating brass meridian rings + star-jewels + obelisks)
// - DUSK: Giant Twilight Firefly Apothecary Jar (thick cork-stopper rim + brass collar + swaying star lanterns)
// - CHRISTMAS: Collector's Cubic Mantelpiece Snow-Globe (mahogany music-box pedestal + giant turning brass key + fairy lights)
// - DEFAULT: Chamfered Arena Prism fallback

/** @param {any} kit */
export function buildBrassOrrery(kit) {
  const { THREE, frame, mat, torus, box, cone, octahedron, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.022, edgeOpacity: 0.34 });

  const brassMat = mat({ color: "#e0ab3c", emissive: "#92400e", emissiveIntensity: 0.3, roughness: 0.28, metalness: 0.86 }, "standard");
  const darkBrassMat = mat({ color: "#784918", roughness: 0.5, metalness: 0.75 }, "standard");
  const stoneMat = mat({ color: "#a17240", roughness: 0.88, metalness: 0.06 }, "standard");
  const tealMat = mat({ color: "#14b8a6", emissive: "#0d9488", emissiveIntensity: 0.95, roughness: 0.2 }, "standard");

  // Two MASSIVE tilted brass astrolabe meridian rings studded with turquoise star-jewels.
  const outerR = Math.hypot(frame.halfW, frame.halfD) + 1.45;
  const ringGroupA = new THREE.Group();
  ringGroupA.name = "orrery-ring-group-a";
  ringGroupA.position.set(frame.midX, frame.height * 0.52, frame.midZ);
  ringGroupA.rotation.set(0.38, 0, 0.22);
  kit.group.add(ringGroupA);
  torus("orrery-ring-a", outerR, 0.38, [0, 0, 0], brassMat, undefined, 10, 56, ringGroupA);

  const ringGroupB = new THREE.Group();
  ringGroupB.name = "orrery-ring-group-b";
  ringGroupB.position.set(frame.midX, frame.height * 0.52, frame.midZ);
  ringGroupB.rotation.set(-0.46, 0.6, -0.26);
  kit.group.add(ringGroupB);
  torus("orrery-ring-b", outerR + 1.15, 0.3, [0, 0, 0], darkBrassMat, undefined, 10, 56, ringGroupB);

  // Stud glowing turquoise astrolabe jewels + brass degree fins around ring A.
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const jx = Math.cos(a) * outerR;
    const jy = Math.sin(a) * outerR;
    octahedron(`orrery-ring-jewel-${i}`, [jx, jy, 0], [0.58, 0.58, 0.58], tealMat, undefined, ringGroupA);
  }

  // Stepped sandstone corner plinths + tall brass sundial gnomon obelisks + top corner arch brackets.
  for (const c of frame.corners) {
    const px = c.x + c.sx * 0.85;
    const pz = c.z + c.sz * 0.85;
    box(`orrery-plinth-lo-${c.index}`, [px, 0.55, pz], [2.4, 1.1, 2.4], stoneMat);
    box(`orrery-plinth-hi-${c.index}`, [px, 1.35, pz], [1.7, 0.6, 1.7], darkBrassMat);
    cone(`orrery-gnomon-${c.index}`, [px, 3.35, pz], [0.65, 3.5, 0.65], brassMat);
    octahedron(`orrery-jewel-${c.index}`, [px, frame.height + 0.45, pz], [0.68, 0.92, 0.68], tealMat);
    box(`orrery-cap-x-${c.index}`, [c.x - c.sx * 1.2, frame.height + 0.1, c.z], [2.6, 0.28, 0.34], brassMat);
    box(`orrery-cap-z-${c.index}`, [c.x, frame.height + 0.1, c.z - c.sz * 1.2], [0.34, 0.28, 2.6], brassMat);
  }

  onUpdate((ts) => {
    const t = ts * 0.0004;
    ringGroupA.rotation.y = t;
    ringGroupB.rotation.y = -t * 0.72 + 0.6;
  });
}

/** @param {any} kit */
export function buildFireflyJar(kit) {
  const { frame, mat, box, cylinder, octahedron, sphere, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.036, edgeOpacity: 0.38 });

  const brassMat = mat({ color: "#caa066", emissive: "#78350f", emissiveIntensity: 0.22, roughness: 0.32, metalness: 0.78 }, "standard");
  const corkMat = mat({ color: "#8c6142", roughness: 0.92, metalness: 0.04 }, "standard");
  const corkBandMat = mat({ color: "#5e3d28", roughness: 0.88 }, "standard");
  const charmMat = mat({ color: "#fef08a", emissive: "#fbbf24", emissiveIntensity: 1.35, roughness: 0.2 }, "standard");
  const haloMat = mat({ color: "#fde68a", transparent: true, opacity: 0.22, depthWrite: false });
  const cordMat = mat({ color: "#e9d5ff", emissive: "#c084fc", emissiveIntensity: 0.4 }, "standard");

  // Thick, unmistakable cork-stopper rim crowning the top opening (center stays wide open).
  const topY = frame.height + 0.65;
  const lipT = 1.35;
  const lipH = 1.15;
  box("jar-collar-n", [frame.midX, topY, frame.z0 - lipT * 0.32], [frame.width + lipT * 1.6, lipH, lipT], corkMat);
  box("jar-collar-s", [frame.midX, topY, frame.z1 + lipT * 0.32], [frame.width + lipT * 1.6, lipH, lipT], corkMat);
  box("jar-collar-w", [frame.x0 - lipT * 0.32, topY, frame.midZ], [lipT, lipH, frame.depth + lipT * 0.6], corkMat);
  box("jar-collar-e", [frame.x1 + lipT * 0.32, topY, frame.midZ], [lipT, lipH, frame.depth + lipT * 0.6], corkMat);

  // Antique-brass threaded neck collar right beneath the cork rim.
  const bandY = frame.height - 0.08;
  box("jar-band-n", [frame.midX, bandY, frame.z0 - 0.22], [frame.width + 0.95, 0.48, 0.48], brassMat);
  box("jar-band-s", [frame.midX, bandY, frame.z1 + 0.22], [frame.width + 0.95, 0.48, 0.48], brassMat);
  box("jar-band-w", [frame.x0 - 0.22, bandY, frame.midZ], [0.48, 0.48, frame.depth + 0.95], brassMat);
  box("jar-band-e", [frame.x1 + 0.22, bandY, frame.midZ], [0.48, 0.48, frame.depth + 0.95], brassMat);

  // Brass corner clasps + curved shepherd hooks + large swaying glowing firefly-star lanterns.
  const charms = [];
  for (const c of frame.corners) {
    box(`jar-clasp-bot-${c.index}`, [c.x, 0.45, c.z], [1.15, 0.9, 1.15], brassMat);
    box(`jar-buckle-top-${c.index}`, [c.x + c.sx * 0.42, topY, c.z + c.sz * 0.42], [1.5, 0.32, 1.5], corkBandMat);

    // Extending brass hook arm + hanging firefly star lantern outside each upper corner.
    const hx = c.x + c.sx * 1.95;
    const hz = c.z + c.sz * 1.95;
    box(`jar-hook-${c.index}`, [c.x + c.sx * 1.0, topY + 0.15, c.z + c.sz * 1.0], [2.4, 0.2, 0.22], brassMat, [0, c.sx * c.sz * 0.78, 0]);
    const dropLen = 2.6 + (c.index % 2) * 0.9;
    const cord = cylinder(`jar-cord-${c.index}`, [hx, topY - dropLen * 0.5, hz], 0.06, dropLen, cordMat);
    const star = octahedron(`jar-star-${c.index}`, [hx, topY - dropLen - 0.55, hz], [0.68, 0.95, 0.68], charmMat);
    const halo = sphere(`jar-halo-${c.index}`, [hx, topY - dropLen - 0.55, hz], [1.05, 1.05, 1.05], haloMat);
    charms.push({ cord, star, halo, baseX: hx, phase: c.index * 1.4 });
  }

  onUpdate((ts) => {
    const t = ts * 0.0017;
    for (const ch of charms) {
      const sway = Math.sin(t + ch.phase) * 0.26;
      ch.star.position.x = ch.baseX + sway;
      ch.star.rotation.y = t * 0.9 + ch.phase;
      ch.halo.position.x = ch.baseX + sway;
      ch.cord.position.x = ch.baseX + sway * 0.5;
    }
  });
}

/** @param {any} kit */
export function buildSnowGlobe(kit) {
  const { THREE, frame, mat, box, cylinder, sphere, torus, addShell, onUpdate } = kit;
  addShell({ boundaryOpacity: 0.032, edgeOpacity: 0.36 });

  const woodMat = mat({ color: "#692e1d", roughness: 0.58, metalness: 0.14 }, "standard");
  const woodDarkMat = mat({ color: "#451c11", roughness: 0.68 }, "standard");
  const brassMat = mat({ color: "#facc15", emissive: "#a16207", emissiveIntensity: 0.32, roughness: 0.26, metalness: 0.88 }, "standard");
  const snowMat = mat({ color: "#f8fafc", emissive: "#cbd5e1", emissiveIntensity: 0.2, roughness: 0.85 }, "standard");
  const pineMat = mat({ color: "#15803d", roughness: 0.8 }, "standard");
  const bulbWarmMat = mat({ color: "#fef08a", emissive: "#fbbf24", emissiveIntensity: 1.4 }, "standard");
  const bulbRedMat = mat({ color: "#f87171", emissive: "#ef4444", emissiveIntensity: 1.3 }, "standard");
  const bulbGreenMat = mat({ color: "#4ade80", emissive: "#22c55e", emissiveIntensity: 1.3 }, "standard");
  const bulbMats = [bulbWarmMat, bulbRedMat, bulbGreenMat];

  // Rich stepped mahogany music-box pedestal skirt wrapping the outer base.
  const baseH = 1.25;
  const skirtT = 1.45;
  box("globe-base-n", [frame.midX, baseH * 0.5, frame.z0 - skirtT * 0.5], [frame.width + skirtT * 2, baseH, skirtT], woodMat);
  box("globe-base-s", [frame.midX, baseH * 0.5, frame.z1 + skirtT * 0.5], [frame.width + skirtT * 2, baseH, skirtT], woodMat);
  box("globe-base-w", [frame.x0 - skirtT * 0.5, baseH * 0.5, frame.midZ], [skirtT, baseH, frame.depth], woodMat);
  box("globe-base-e", [frame.x1 + skirtT * 0.5, baseH * 0.5, frame.midZ], [skirtT, baseH, frame.depth], woodMat);

  // Brass bevel trim + gleaming front gold nameplate.
  box("globe-trim-n", [frame.midX, baseH + 0.14, frame.z0 - 0.55], [frame.width + 2.1, 0.24, 0.32], brassMat);
  box("globe-trim-s", [frame.midX, baseH + 0.14, frame.z1 + 0.55], [frame.width + 2.1, 0.24, 0.32], brassMat);
  box("globe-trim-w", [frame.x0 - 0.55, baseH + 0.14, frame.midZ], [0.32, 0.24, frame.depth + 2.1], brassMat);
  box("globe-trim-e", [frame.x1 + 0.55, baseH + 0.14, frame.midZ], [0.32, 0.24, frame.depth + 2.1], brassMat);
  box("globe-plaque", [frame.midX, baseH * 0.52, frame.z1 + skirtT + 0.08], [5.2, 0.68, 0.18], brassMat);

  // Brass corner pillars with plump snow-drifted corner caps + peppermint finial knobs.
  for (const c of frame.corners) {
    cylinder(`globe-rod-${c.index}`, [c.x, frame.height * 0.5, c.z], 0.24, frame.height, brassMat);
    box(`globe-foot-${c.index}`, [c.x + c.sx * 0.6, 0.25, c.z + c.sz * 0.6], [1.6, 0.5, 1.6], woodDarkMat);
    sphere(`globe-snowcap-${c.index}`, [c.x, frame.height + 0.35, c.z], [1.25, 0.65, 1.25], snowMat);
    sphere(`globe-finial-${c.index}`, [c.x, frame.height + 0.92, c.z], [0.38, 0.38, 0.38], bulbRedMat);
  }

  // GIANT slowly turning brass wind-up key protruding boldly from the right pedestal flank!
  const keyGroup = new THREE.Group();
  keyGroup.name = "globe-windup-key";
  keyGroup.position.set(frame.x1 + skirtT + 0.2, baseH * 0.55, frame.midZ + frame.halfD * 0.35);
  kit.group.add(keyGroup);
  cylinder("globe-key-shaft", [0.85, 0, 0], 0.22, 1.9, brassMat, [0, 0, Math.PI * 0.5], keyGroup);
  torus("globe-key-loop-a", 0.88, 0.2, [2.05, 0.65, 0], brassMat, [0, Math.PI * 0.5, 0], 8, 20, keyGroup);
  torus("globe-key-loop-b", 0.88, 0.2, [2.05, -0.65, 0], brassMat, [0, Math.PI * 0.5, 0], 8, 20, keyGroup);

  // Pine-garland top eaves draped with chunky glowing fairy-light bulbs around all 4 top edges.
  box("globe-garland-n", [frame.midX, frame.height + 0.08, frame.z0 - 0.18], [frame.width, 0.32, 0.34], pineMat);
  box("globe-garland-s", [frame.midX, frame.height + 0.08, frame.z1 + 0.18], [frame.width, 0.32, 0.34], pineMat);
  box("globe-garland-w", [frame.x0 - 0.18, frame.height + 0.08, frame.midZ], [0.34, 0.32, frame.depth], pineMat);
  box("globe-garland-e", [frame.x1 + 0.18, frame.height + 0.08, frame.midZ], [0.34, 0.32, frame.depth], pineMat);

  const bulbs = [];
  const countX = 8;
  for (let i = 1; i < countX; i++) {
    const t = i / countX;
    const x = frame.x0 + t * frame.width;
    const sag = Math.sin(t * Math.PI) * 0.42;
    const bN = sphere(`globe-bulb-n-${i}`, [x, frame.height - sag, frame.z0 - 0.36], [0.3, 0.3, 0.3], bulbMats[i % 3]);
    const bS = sphere(`globe-bulb-s-${i}`, [x, frame.height - sag, frame.z1 + 0.36], [0.3, 0.3, 0.3], bulbMats[(i + 1) % 3]);
    bulbs.push({ mesh: bN, phase: i * 0.8 }, { mesh: bS, phase: i * 0.8 + 1.5 });
  }
  const countZ = 6;
  for (let i = 1; i < countZ; i++) {
    const t = i / countZ;
    const z = frame.z0 + t * frame.depth;
    const sag = Math.sin(t * Math.PI) * 0.36;
    const bW = sphere(`globe-bulb-w-${i}`, [frame.x0 - 0.36, frame.height - sag, z], [0.3, 0.3, 0.3], bulbMats[i % 3]);
    const bE = sphere(`globe-bulb-e-${i}`, [frame.x1 + 0.36, frame.height - sag, z], [0.3, 0.3, 0.3], bulbMats[(i + 2) % 3]);
    bulbs.push({ mesh: bW, phase: i * 1.1 }, { mesh: bE, phase: i * 1.1 + 2.0 });
  }

  onUpdate((ts) => {
    keyGroup.rotation.x = ts * 0.0014;
    const t = ts * 0.0034;
    for (const b of bulbs) {
      const s = 0.82 + Math.sin(t + b.phase) * 0.25;
      b.mesh.scale.setScalar(0.3 * s);
    }
  });
}

/** @param {any} kit */
export function buildArenaPrism(kit) {
  const { frame, spec, mat, cylinder, addShell } = kit;
  addShell({ boundaryOpacity: 0.04, edgeOpacity: 0.5 });
  const postMat = mat({ color: spec.colors.corner, transparent: true, opacity: 0.78, depthWrite: false });
  for (const c of frame.corners) {
    cylinder(`prism-post-${c.index}`, [c.x, frame.height * 0.5, c.z], 0.2, frame.height + 0.3, postMat);
  }
}
