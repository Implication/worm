// Weather particle physics: landing ground-glow flashes + ground residue.
import { COLS, ROWS, THEME_PALETTES, WEATHER_REGISTRY, effectiveWeather, meteorStyle } from "../data.js";
import { cellAt, SAND_HALF, SAFE_RADIUS, districtActive, towerAt } from "../sandbox.js";
import { hasArchitecture } from "../architecture.js";
import { overlayOf, OV } from "../chronicle.js";

const GROUND_N = COLS * ROWS;
const FLASH_MAX = 48;    // pooled ground glow flashes
const EMBER_MAX = 56;    // pooled transient glow spots
const BOLT_SLOTS = 2;    // concurrent arena lightning bolts
const BOLT_SEG_MAX = 24; // segment instances per bolt slot (column + branches)
const RES_CAP = GROUND_N; // matte decals: at most one per cell

// Residue kind ids (0 = empty).
const T_WET = 1, T_SNOW = 2, T_LAVA = 3, T_ASH = 4, T_PETALS = 5, T_SCORCH = 6;
const TYPE_BY_NAME = { wet: T_WET, snow: T_SNOW, lava: T_LAVA, ash: T_ASH, petals: T_PETALS, scorch: T_SCORCH };
const TYPE_NAME = ["", "wet", "snow", "lava", "ash", "petals", "scorch"];
// Decay lifetimes in seconds (~30-60s window; snow lingers, scorch longest).
const LIFE = [0, 34, 52, 44, 40, 36, 58];
// Ground-flash tint per residue kind — same "surface lights up and fades"
// read as the worm's platform-hit ripple, tinted per weather (rain = cool
// blue-white, snow = soft white, lava = orange, …). Index 0 = fallback.
const FLASH_HEX = ["#bcd7ff", "#bcd7ff", "#dfe9ff", "#ff8a3c", "#9aa3b2", "#f9a8d4", "#ff7a2f"];

// Per-residue-kind brightness gain from carry (index = kind id). Wet sheen
// patches are dark by nature and need the most lift; lava puddles are
// self-luminous (glow mesh) and scorch marks stay as-is.
const CARRY_GAIN = [0, 0.55, 0.30, 0, 0.3, 0.3, 0];

export function createWeatherFx(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cx, cz, cam, tune, trail, onMeteorImpact, onWeatherStrike, onOceanImpact } = ctx;

  // Precomputed per-cell CARRY coefficient: the arena's neon district (CYBER
  const carry = new Float32Array(GROUND_N);
  for (let gz = 0; gz < ROWS; gz++) {
    const t = Math.max(0, Math.min(1, ((gz - cz) + 1) / 8));
    const s = t * t * (3 - 2 * t);   // smoothstep taper
    for (let gx = 0; gx < COLS; gx++) carry[gz * COLS + gx] = s;
  }

  // ---- Materials + instanced pools ------------------------------------
  const matMatte = new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.04 });
  const matte = new THREE.InstancedMesh(box, matMatte, RES_CAP);
  matte.frustumCulled = false;
  matte.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  matte.count = 0;
  scene.add(matte);

  const matGlow = new THREE.MeshBasicMaterial({ toneMapped: false });
  const glow = new THREE.InstancedMesh(box, matGlow, RES_CAP + EMBER_MAX);
  glow.frustumCulled = false;
  glow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  glow.count = 0;
  scene.add(glow);

  // Landing flashes: flat additive quads hugging the surface — the ground
  // itself lights up (same read as the eat/death floor ripple), expanding
  // and fading instead of throwing particles into the air.
  const matFlash = new THREE.MeshBasicMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  const flash = new THREE.InstancedMesh(box, matFlash, FLASH_MAX);
  flash.frustumCulled = false;
  flash.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  flash.count = 0;
  scene.add(flash);

  // Arena lightning: jagged emissive voxel columns from the sky deck down to
  const boltMat = new THREE.MeshBasicMaterial({
    color: 0xffffff, fog: false, transparent: true, opacity: 0.95,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const boltMesh = new THREE.InstancedMesh(box, boltMat, BOLT_SLOTS * BOLT_SEG_MAX);
  boltMesh.frustumCulled = false;
  boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  boltMesh.count = 0;
  boltMesh.renderOrder = 6;
  scene.add(boltMesh);

  // ---- Multi-layer voxel particle rig (worm#60) --------------------------
  const PRECIP_MAX = 600;     // pool capacity (RAIN_MAX parity)
  const PRECIP_BASE = 200;    // arena drop budget at rain=1.0
  const PRECIP_SAND_MUL = 3;  // sandbox spreads precipitation over ~3.4x area
  const BLIZZARD_MAX = 3200;  // dedicated SNOWSTORM volume (front flakes + streaks)
  const BLIZZARD_FRONT = 650; // first N instances = soft foreground flakes
  const SHEET_MAX = 14;       // drifting sheet slabs
  const SHEET_CELLS = 44;     // voxel cells per sheet (pixelated slab)
  const SHEET_CELL = 0.5;     // world units per cell
  const SHEET_STEP = 0.25;    // position quantization (stepped voxel motion)
  const BURST_MAX = 240;      // Layer C pool (sparks + bits share capacity)
  const B_SPARK = 0, B_DROP = 1, B_KICK = 2, B_DEBRIS = 3;

  const matPrecip = new THREE.MeshBasicMaterial({ color: 0xbcd7ff, transparent: true, opacity: 0.5 });
  const precip = new THREE.InstancedMesh(box, matPrecip, PRECIP_MAX);
  precip.frustumCulled = false;
  precip.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  precip.count = 0;
  scene.add(precip);

  // Dedicated blizzard volume (SNOWSTORM): large soft foreground flakes plus
  // fast wind-sheared streaks elongated along the wind vector, running
  // alongside the light-snow flakes for multi-layer depth.
  const matBlizzard = new THREE.MeshBasicMaterial({ color: 0xf4f8fd, transparent: true, opacity: 0.92 });
  const blizzard = new THREE.InstancedMesh(box, matBlizzard, BLIZZARD_MAX);
  blizzard.frustumCulled = false;
  blizzard.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  blizzard.count = 0;
  scene.add(blizzard);

  // Layer B: every cell of every sheet in one instanced mesh (per-sheet
  // activity via the count window); crisp blowing-snow ribbons toned down
  // so gusts read as fast white snow sweeping the dark city.
  const matSheet = new THREE.MeshBasicMaterial({ color: 0xd9e8f8, transparent: true, opacity: 0.075, depthWrite: false });
  const sheets = new THREE.InstancedMesh(box, matSheet, SHEET_MAX * SHEET_CELLS);
  sheets.frustumCulled = false;
  sheets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sheets.count = 0;
  scene.add(sheets);

  // DUSK valley fog sea (strictly DUSK arena only): multi-tiered billowing cloud-alpha
  // ribbons wrapping the cliff skirt (y=-14..-2.2) & valley cottages even in CLEAR.
  const DUSK_MIST_N = 36;
  let duskMistTex = null;
  if (typeof document !== "undefined" && THREE.CanvasTexture) {
    const mc = document.createElement("canvas");
    mc.width = 128; mc.height = 128;
    const mctx = mc.getContext("2d");
    if (mctx) {
      // Three overlapping soft lobes yield organic billowing fog banks rather than uniform ovals.
      const lobes = [
        [64, 64, 58, 0.78],
        [44, 68, 40, 0.46],
        [84, 60, 42, 0.48],
      ];
      for (const [lx, ly, lr, la] of lobes) {
        const mg = mctx.createRadialGradient(lx, ly, 4, lx, ly, lr);
        mg.addColorStop(0, `rgba(255,255,255,${la})`);
        mg.addColorStop(0.45, `rgba(244,236,244,${(la * 0.62).toFixed(2)})`);
        mg.addColorStop(0.78, `rgba(222,210,228,${(la * 0.22).toFixed(2)})`);
        mg.addColorStop(1, "rgba(222,210,228,0)");
        mctx.fillStyle = mg;
        mctx.fillRect(0, 0, 128, 128);
      }
      duskMistTex = new THREE.CanvasTexture(mc);
      if (THREE.LinearFilter) {
        duskMistTex.minFilter = THREE.LinearFilter;
        duskMistTex.magFilter = THREE.LinearFilter;
      }
      duskMistTex.generateMipmaps = false;
    }
  }
  const duskMistGeo = THREE.PlaneGeometry ? new THREE.PlaneGeometry(1, 1) : box;
  const matDuskMist = new THREE.MeshBasicMaterial({
    color: 0xffffff, map: duskMistTex, transparent: true, opacity: 0.46,
    depthWrite: false, fog: false, side: THREE.DoubleSide,
  });
  const duskMist = new THREE.InstancedMesh(duskMistGeo, matDuskMist, DUSK_MIST_N);
  duskMist.frustumCulled = false;
  duskMist.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  duskMist.count = 0;
  duskMist.visible = false;
  duskMist.renderOrder = 2;
  scene.add(duskMist);

  const dmAng = new Float32Array(DUSK_MIST_N);
  const dmRad = new Float32Array(DUSK_MIST_N);
  const dmY = new Float32Array(DUSK_MIST_N);
  const dmW = new Float32Array(DUSK_MIST_N);
  const dmD = new Float32Array(DUSK_MIST_N);
  const dmSpd = new Float32Array(DUSK_MIST_N);
  const dmPh = new Float32Array(DUSK_MIST_N);
  const dmTier = new Uint8Array(DUSK_MIST_N);
  {
    let seed = 25801;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < DUSK_MIST_N; i++) {
      // Tier 0: broad lower valley sea (14); Tier 1: mid cliff skirt (12); Tier 2: upper outer wisps (10).
      const tier = i < 14 ? 0 : (i < 26 ? 1 : 2);
      dmTier[i] = tier;
      const ringN = tier === 0 ? 14 : (tier === 1 ? 12 : 10);
      const idx = tier === 0 ? i : (tier === 1 ? i - 14 : i - 26);
      dmAng[i] = (idx / ringN) * Math.PI * 2 + (rnd() - 0.5) * 0.24 + tier * 0.31;
      if (tier === 0) {
        dmRad[i] = 36 + rnd() * 38;
        dmY[i] = -13.6 + rnd() * 2.8;
        dmW[i] = 44 + rnd() * 24;
        dmD[i] = 30 + rnd() * 16;
        dmSpd[i] = 0.008 + rnd() * 0.010;
      } else if (tier === 1) {
        dmRad[i] = 28 + rnd() * 16;
        dmY[i] = -9.8 + rnd() * 4.2;
        dmW[i] = 30 + rnd() * 16;
        dmD[i] = 18 + rnd() * 10;
        dmSpd[i] = 0.014 + rnd() * 0.012;
      } else {
        // Upper wisps stay outside cliff edge (r>=33) so the playable plateau stays 100% clear.
        dmRad[i] = 34 + rnd() * 18;
        dmY[i] = -5.2 + rnd() * 2.4;
        dmW[i] = 24 + rnd() * 12;
        dmD[i] = 14 + rnd() * 8;
        dmSpd[i] = 0.019 + rnd() * 0.014;
      }
      dmPh[i] = rnd() * Math.PI * 2;
    }
  }
  const DUSK_MIST_STYLES = {
    CLEAR:     { color: 0xcabec9, warm: 0xe6cbc4, op: 0.46, lift: 0.0, spd: 1.0 },
    FOG:       { color: 0xd4cadc, warm: 0xe6d0d8, op: 0.56, lift: 0.8, spd: 0.85 },
    WETFOG:    { color: 0xbec2d6, warm: 0xdac8d0, op: 0.52, lift: 0.6, spd: 0.95 },
    EERIE:     { color: 0xbdb6cf, warm: 0xd2c6d8, op: 0.54, lift: 0.7, spd: 0.72 },
    RAIN:      { color: 0xa2aac2, warm: 0xcab6c0, op: 0.44, lift: 0.2, spd: 1.35 },
    STORM:     { color: 0x848ba8, warm: 0xb0a0b4, op: 0.48, lift: 0.4, spd: 1.85 },
    PETALS:    { color: 0xd9b0b4, warm: 0xeec4ac, op: 0.44, lift: 0.2, spd: 1.15 },
    FIREFLIES: { color: 0xaca0be, warm: 0xd8bca2, op: 0.40, lift: 0.1, spd: 0.80 },
    SNOW:      { color: 0xe0d8e4, warm: 0xecd8dc, op: 0.50, lift: 0.4, spd: 0.90 },
    METEORS:   { color: 0xbda0be, warm: 0xe0b8b0, op: 0.42, lift: 0.2, spd: 0.95 },
  };
  let duskMistOp = 0.46;
  let duskMistLift = 0.0;
  let duskMistWeather = "";
  const duskMistCol = new THREE.Color(0xcabec9);
  const duskMistWarm = new THREE.Color(0xe6cbc4);

  // Layer C: additive spark cubes (toneMapped off → the bloom threshold
  // picks them up as crisp emissive voxels) + per-instance-color bits.
  const matSpark = new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending,
    depthWrite: false, toneMapped: false,
  });
  const sparks = new THREE.InstancedMesh(box, matSpark, BURST_MAX);
  sparks.frustumCulled = false;
  sparks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sparks.count = 0;
  sparks.renderOrder = 6;
  scene.add(sparks);
  const matBit = new THREE.MeshBasicMaterial({});
  const bits = new THREE.InstancedMesh(box, matBit, BURST_MAX);
  bits.frustumCulled = false;
  bits.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  bits.count = 0;
  scene.add(bits);

  // ---- Signature Weather Spectacles (AURORA, EMBERFALL, PETALS, FIREFLIES, METEORS) ----
  // Dedicated zero-allocation instanced pools giving each scenic weather its
  // own unmistakable silhouette + CYBER-unique visual twists when theme==="CYBER".
  const SPEC_MAX = 1024;
  const matSpec = new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending,
    depthWrite: false, toneMapped: false, fog: false,
  });
  const specMesh = new THREE.InstancedMesh(box, matSpec, SPEC_MAX);
  specMesh.frustumCulled = false;
  specMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  specMesh.count = 0;
  specMesh.renderOrder = 6;
  scene.add(specMesh);

  // Sculpted craggy rock sphere for METEORS: faceted low-poly asteroid ball
  // with deterministic crater/ridge displacement (falls back to box in tests).
  let rockGeo = box;
  if (THREE.IcosahedronGeometry) {
    rockGeo = new THREE.IcosahedronGeometry(1, 2);
    const pos = rockGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      // Multi-frequency rocky ridges + crater depressions (constant, sculpted rock)
      const n1 = Math.sin(vx * 3.1 + vy * 2.7) * Math.cos(vz * 3.3 - vx * 1.9);
      const n2 = Math.sin(vx * 6.4 - vz * 5.2) * Math.sin(vy * 5.8 + 1.1);
      const crater = Math.max(0, 0.28 - Math.hypot(vx - 0.45, vy + 0.25, vz - 0.48)) * 0.42
                   + Math.max(0, 0.24 - Math.hypot(vx + 0.52, vy - 0.38, vz - 0.35)) * 0.38;
      const r = 1.0 + n1 * 0.11 + n2 * 0.045 - crater;
      pos.setXYZ(i, vx * r, vy * r, vz * r);
    }
    rockGeo.computeVertexNormals();
  }
  const ringGeo = THREE.TorusGeometry ? new THREE.TorusGeometry(1, 0.016, 8, 56) : box;

  // Background horizon meteor rock + orbiting debris + falling rock meteors
  // (fog:false so the distant horizon rock reads huge & crisp like hurricane.js).
  const METEOR_ROCK_MAX = 56;
  const matMeteorRock = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.94, metalness: 0.14, flatShading: true,
    emissive: 0x3b120a, emissiveIntensity: 0.34, fog: false,
  });
  const meteorRockMesh = new THREE.InstancedMesh(rockGeo, matMeteorRock, METEOR_ROCK_MAX);
  meteorRockMesh.frustumCulled = false;
  meteorRockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  meteorRockMesh.count = 0;
  meteorRockMesh.renderOrder = 5;
  scene.add(meteorRockMesh);

  // Holographic faceted wireframe projection shell over the giant rock ball
  const matMeteorHolo = new THREE.MeshBasicMaterial({
    color: 0xffffff, wireframe: true, transparent: true, opacity: 0.32,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false,
  });
  const meteorHoloMesh = new THREE.InstancedMesh(rockGeo, matMeteorHolo, 2);
  meteorHoloMesh.frustumCulled = false;
  meteorHoloMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  meteorHoloMesh.count = 0;
  meteorHoloMesh.renderOrder = 6;
  scene.add(meteorHoloMesh);

  // Holographic scan / orbital rings around the giant rock (hurricane.js language)
  const matMeteorRing = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.62,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false,
  });
  const meteorRingMesh = new THREE.InstancedMesh(ringGeo, matMeteorRing, 4);
  meteorRingMesh.frustumCulled = false;
  meteorRingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  meteorRingMesh.count = 0;
  meteorRingMesh.renderOrder = 6;
  scene.add(meteorRingMesh);

  // Natural craggy meteorite rock geometry (GARDEN power-fantasy stone meteors:
  // higher-detail irregular boulder, smooth-shaded ridges & chipped facets,
  // zero holographic wireframe/scan rings; falls back to box in tests).
  let naturalRockGeo = box;
  if (THREE.IcosahedronGeometry) {
    naturalRockGeo = new THREE.IcosahedronGeometry(1, 3);
    const nPos = naturalRockGeo.attributes.position;
    for (let i = 0; i < nPos.count; i++) {
      const vx = nPos.getX(i), vy = nPos.getY(i), vz = nPos.getZ(i);
      const ridge = Math.abs(Math.sin(vx * 3.7 + vy * 2.3) * Math.cos(vz * 3.1 - vx * 2.1));
      const crag = Math.sin(vx * 7.8 - vz * 6.4) * Math.sin(vy * 7.1 + 0.9);
      const chip = Math.max(0, 0.34 - Math.hypot(vx - 0.52, vy - 0.31, vz + 0.42)) * 0.55
                 + Math.max(0, 0.30 - Math.hypot(vx + 0.44, vy + 0.39, vz - 0.48)) * 0.48;
      // Slight natural elongation + angular rock bevel so it never reads as a ball
      const r = 0.96 + ridge * 0.19 + crag * 0.065 - chip;
      nPos.setXYZ(i, vx * r * 1.12, vy * r * 0.86, vz * r * 0.98);
    }
    naturalRockGeo.computeVertexNormals();
  }
  const matNaturalRock = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.92, metalness: 0.08, flatShading: false,
    emissive: 0x092e1f, emissiveIntensity: 0.24, fog: false,
  });
  const naturalRockMesh = new THREE.InstancedMesh(naturalRockGeo, matNaturalRock, METEOR_ROCK_MAX);
  naturalRockMesh.frustumCulled = false;
  naturalRockMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  naturalRockMesh.count = 0;
  naturalRockMesh.renderOrder = 5;
  scene.add(naturalRockMesh);

  // Smooth emerald/jade spirit aura & tapered comet wake for natural meteors
  // (replaces CYBER's boxy wireframe/scan-ring/cube-trail aesthetic in GARDEN).
  const METEOR_AURA_MAX = 64;
  const auraGeo = THREE.SphereGeometry ? new THREE.SphereGeometry(1, 14, 10) : box;
  const matMeteorAura = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.28,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false,
  });
  const meteorAuraMesh = new THREE.InstancedMesh(auraGeo, matMeteorAura, METEOR_AURA_MAX);
  meteorAuraMesh.frustumCulled = false;
  meteorAuraMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  meteorAuraMesh.count = 0;
  meteorAuraMesh.renderOrder = 6;
  scene.add(meteorAuraMesh);

  const wakeGeo = THREE.ConeGeometry ? new THREE.ConeGeometry(0.65, 1, 10, 1, true) : box;
  const matMeteorWake = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.56,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, fog: false,
    side: THREE.DoubleSide,
  });
  const meteorWakeMesh = new THREE.InstancedMesh(wakeGeo, matMeteorWake, METEOR_AURA_MAX);
  meteorWakeMesh.frustumCulled = false;
  meteorWakeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  meteorWakeMesh.count = 0;
  meteorWakeMesh.renderOrder = 6;
  scene.add(meteorWakeMesh);

  // Volcanic meteor craters (worm#221): charred basalt rim + molten magma core
  // that cool/repair over time and occasionally erupt molten rock/sparks.
  const CRATER_MAX = 18;
  const craterRimGeo = THREE.RingGeometry ? new THREE.RingGeometry(0.42, 1.0, 14) : box;
  const matCraterRim = new THREE.MeshStandardMaterial({
    color: 0x231b1a, roughness: 0.95, metalness: 0.05,
    side: THREE.DoubleSide, transparent: true, opacity: 0.88,
  });
  const craterRimMesh = new THREE.InstancedMesh(craterRimGeo, matCraterRim, CRATER_MAX);
  craterRimMesh.frustumCulled = false;
  craterRimMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  craterRimMesh.count = 0;
  craterRimMesh.renderOrder = 2;
  scene.add(craterRimMesh);

  const craterPoolGeo = THREE.RingGeometry ? new THREE.RingGeometry(0.01, 0.44, 12) : box;
  const matCraterPool = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.86,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    side: THREE.DoubleSide,
  });
  const craterPoolMesh = new THREE.InstancedMesh(craterPoolGeo, matCraterPool, CRATER_MAX);
  craterPoolMesh.frustumCulled = false;
  craterPoolMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  craterPoolMesh.count = 0;
  craterPoolMesh.renderOrder = 3;
  scene.add(craterPoolMesh);

  const crX = new Float32Array(CRATER_MAX), crY = new Float32Array(CRATER_MAX),
        crZ = new Float32Array(CRATER_MAX), crR = new Float32Array(CRATER_MAX),
        crLife = new Float32Array(CRATER_MAX), crMax = new Float32Array(CRATER_MAX),
        crMagmaT = new Float32Array(CRATER_MAX);
  const crErupt = new Uint8Array(CRATER_MAX);
  let crCursor = 0;

  // Volcanic ocean meteor shockwave rings (worm#221): expanding foam/aqua wave
  // when meteors strike the surrounding island ocean.
  const WAVE_MAX = 16;
  const waveRingGeo = THREE.RingGeometry ? new THREE.RingGeometry(0.68, 1.0, 24) : box;
  const matOceanWave = new THREE.MeshBasicMaterial({
    color: 0x7ca6b4, transparent: true, opacity: 0.72,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    side: THREE.DoubleSide,
  });
  const oceanWaveMesh = new THREE.InstancedMesh(waveRingGeo, matOceanWave, WAVE_MAX);
  oceanWaveMesh.frustumCulled = false;
  oceanWaveMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  oceanWaveMesh.count = 0;
  oceanWaveMesh.renderOrder = 4;
  scene.add(oceanWaveMesh);

  const wvX = new Float32Array(WAVE_MAX), wvY = new Float32Array(WAVE_MAX),
        wvZ = new Float32Array(WAVE_MAX), wvMaxR = new Float32Array(WAVE_MAX),
        wvLife = new Float32Array(WAVE_MAX), wvMax = new Float32Array(WAVE_MAX);
  let wvCursor = 0;

  // Stylized Sakura petal geometry: tapered base, rounded widening lobes,
  // iconic V-notch at the tip, and subtle 3D cup so tumbling petals catch light
  // unmistakably as cherry blossoms (falls back to box under headless THREE mocks).
  let petalGeo = box;
  if (THREE.Shape && THREE.ShapeGeometry) {
    const petalShape = new THREE.Shape();
    petalShape.moveTo(0, -0.5);
    petalShape.bezierCurveTo(0.32, -0.32, 0.42, 0.14, 0.18, 0.48);
    petalShape.lineTo(0, 0.30);     // iconic sakura tip notch
    petalShape.lineTo(-0.18, 0.48);
    petalShape.bezierCurveTo(-0.42, 0.14, -0.32, -0.32, 0, -0.5);
    petalGeo = new THREE.ShapeGeometry(petalShape, 5);
    const pPos = petalGeo.attributes.position;
    for (let i = 0; i < pPos.count; i++) {
      const px = pPos.getX(i), py = pPos.getY(i);
      pPos.setZ(i, -(px * px) * 0.45 + Math.sin((py + 0.5) * Math.PI) * 0.08);
    }
    petalGeo.computeVertexNormals();
  }

  const PETAL_MAX = 860;
  const matPetal = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.94, side: THREE.DoubleSide });
  const petalMesh = new THREE.InstancedMesh(petalGeo, matPetal, PETAL_MAX);
  petalMesh.frustumCulled = false;
  petalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  petalMesh.count = 0;
  scene.add(petalMesh);

  // Additive holo-sakura petal mesh (CYBER artificial-spring luminous petals)
  const matHoloPetal = new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0.90, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const holoPetalMesh = new THREE.InstancedMesh(petalGeo, matHoloPetal, PETAL_MAX);
  holoPetalMesh.frustumCulled = false;
  holoPetalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  holoPetalMesh.count = 0;
  holoPetalMesh.renderOrder = 6;
  scene.add(holoPetalMesh);

  // Preallocated spectacle state (zero per-frame allocations)
  const EMBER_SPEC_N = 300;
  const esX = new Float32Array(EMBER_SPEC_N), esY = new Float32Array(EMBER_SPEC_N),
        esZ = new Float32Array(EMBER_SPEC_N), esV = new Float32Array(EMBER_SPEC_N),
        esPh = new Float32Array(EMBER_SPEC_N), esRad = new Float32Array(EMBER_SPEC_N);
  for (let i = 0; i < EMBER_SPEC_N; i++) {
    esX[i] = (Math.random() - 0.5) * 48;
    esY[i] = Math.random() * 13.5;
    esZ[i] = (Math.random() - 0.5) * 48;
    esV[i] = 1.7 + Math.random() * 2.6;
    esPh[i] = Math.random() * Math.PI * 2;
    esRad[i] = 0.6 + Math.random() * 1.9;
  }
  let emberPopTimer = 0.25;

  const ptX = new Float32Array(PETAL_MAX), ptY = new Float32Array(PETAL_MAX),
        ptZ = new Float32Array(PETAL_MAX), ptV = new Float32Array(PETAL_MAX),
        ptPh = new Float32Array(PETAL_MAX);
  const ptEddy = new Uint8Array(PETAL_MAX);
  for (let i = 0; i < PETAL_MAX; i++) {
    ptX[i] = (Math.random() - 0.5) * 56;
    ptY[i] = Math.random() * 13.5;
    ptZ[i] = (Math.random() - 0.5) * 56;
    ptV[i] = 0.75 + Math.random() * 1.05;
    ptPh[i] = Math.random() * Math.PI * 2;
    ptEddy[i] = i < 110 ? 1 : 0;   // low swirling street-level eddies
  }

  const FIREFLY_N = 260;
  const ffX = new Float32Array(FIREFLY_N), ffY = new Float32Array(FIREFLY_N),
        ffZ = new Float32Array(FIREFLY_N), ffPh = new Float32Array(FIREFLY_N),
        ffFreq = new Float32Array(FIREFLY_N), ffRad = new Float32Array(FIREFLY_N);
  for (let i = 0; i < FIREFLY_N; i++) {
    ffX[i] = (Math.random() - 0.5) * 56;
    ffY[i] = 0.45 + Math.random() * 5.2;
    ffZ[i] = (Math.random() - 0.5) * 56;
    ffPh[i] = Math.random() * Math.PI * 2;
    ffFreq[i] = 1.1 + Math.random() * 1.9;
    ffRad[i] = 0.9 + Math.random() * 2.4;
  }

  // Background horizon meteor rock landmark (modeled after hurricane.js's
  const METEOR_POS = { x: -48, y: 19.5, z: -62 };
  const METEOR_R = 15.5;
  let meteorAnchored = false, meteorAnchorX = 0, meteorAnchorZ = 0, meteorSandboxSnap = false;
  let auroraAnchored = false, auroraAnchorX = 0, auroraAnchorZ = 0, auroraSandboxSnap = false;
  const ORBIT_DEB_N = 20;
  const odAng = new Float32Array(ORBIT_DEB_N), odRad = new Float32Array(ORBIT_DEB_N),
        odY = new Float32Array(ORBIT_DEB_N), odW = new Float32Array(ORBIT_DEB_N),
        odSz = new Float32Array(ORBIT_DEB_N);
  {
    let sd = 4201;
    const rnd = () => { sd = (sd * 1664525 + 1013904223) >>> 0; return sd / 4294967296; };
    for (let i = 0; i < ORBIT_DEB_N; i++) {
      odAng[i] = rnd() * Math.PI * 2;
      odRad[i] = METEOR_R * (1.22 + rnd() * 0.42);
      odY[i] = (rnd() - 0.5) * METEOR_R * 1.15;
      odW[i] = (0.14 + rnd() * 0.18) * (i % 2 ? 1 : -1);
      odSz[i] = 0.55 + rnd() * 1.05;
    }
  }
  // 6 slowly descending background flaming rock meteors along the distant horizon
  const BG_METEOR_N = 6;
  const bgmAng = new Float32Array([-0.92, -0.52, 0.28, 0.62, -0.22, 0.94]);
  const bgmDist = new Float32Array([54, 66, 58, 70, 76, 62]);
  const bgmSize = new Float32Array([2.2, 1.75, 2.0, 1.55, 2.4, 1.65]);
  const bgmPh = new Float32Array([0.1, 0.42, 0.73, 0.26, 0.58, 0.87]);
  // 14 uncluttered diagonal falling rock meteors (sculpted rock artifacts
  // matching the giant background meteor, with sleek holographic/fiery trails)
  const FAST_METEOR_N = 14;
  const fmX = new Float32Array(FAST_METEOR_N), fmY = new Float32Array(FAST_METEOR_N),
        fmZ = new Float32Array(FAST_METEOR_N), fmSpd = new Float32Array(FAST_METEOR_N),
        fmSz = new Float32Array(FAST_METEOR_N);
  for (let i = 0; i < FAST_METEOR_N; i++) {
    fmX[i] = (Math.random() - 0.5) * 48;
    fmY[i] = 2.0 + Math.random() * 14.5;
    fmZ[i] = (Math.random() - 0.5) * 48;
    fmSpd[i] = 7.5 + Math.random() * 4.5;
    fmSz[i] = 0.26 + Math.random() * 0.20;
  }

  const SPEC_COL_A = new THREE.Color(), SPEC_COL_B = new THREE.Color(), SPEC_COL_C = new THREE.Color();
  const PETAL_PAL = [0xf9a8d4, 0xf472b6, 0xfce7f3, 0xec4899, 0xfbcfe8, 0xffffff];
  const EMBER_PAL = [0xff4500, 0xfb923c, 0xfacc15, 0xfef08a];
  const FIREFLY_PAL = [0xfde047, 0xbef264, 0xfef08a, 0xfacc15];
  const CYBER_FIREFLY_PAL = [0x22d3ee, 0xec4899, 0x67e8f9, 0xf472b6, 0x22d3ee, 0xec4899, 0xfde047, 0xfacc15];
  const BASALT_PAL = [0x3d353c, 0x4b4046, 0x2f282f, 0x54444a];
  const AURORA_RIBBONS = [
    { radius: 78, yBase: 14.0, hBase: 10.5, hAmp: 12.0, cols: 40, arc: 2.3, gain: 0.54 },
    { radius: 94, yBase: 18.5, hBase: 12.5, hAmp: 13.0, cols: 40, arc: 2.4, gain: 0.46 },
  ];

  // Layer A precipitation field (typed arrays; seeded once, recycled in place).
  const pX = new Float32Array(PRECIP_MAX), pY = new Float32Array(PRECIP_MAX),
        pZ = new Float32Array(PRECIP_MAX), pV = new Float32Array(PRECIP_MAX),
        pS = new Float32Array(PRECIP_MAX), pPh = new Float32Array(PRECIP_MAX);
  const pBand = new Uint8Array(PRECIP_MAX), pStyle = new Uint8Array(PRECIP_MAX);
  for (let i = 0; i < PRECIP_MAX; i++) {
    pX[i] = (Math.random() - 0.5) * (COLS + 10);
    pY[i] = Math.random() * 12;
    pZ[i] = (Math.random() - 0.5) * (ROWS + 10);
    pPh[i] = Math.random() * Math.PI * 2;
    pBand[i] = i % 3;   // deterministic depth-parallax band split
  }
  // Blizzard volume: front/streak split fixed at build time.
  const bX = new Float32Array(BLIZZARD_MAX), bY = new Float32Array(BLIZZARD_MAX),
        bZ = new Float32Array(BLIZZARD_MAX), bV = new Float32Array(BLIZZARD_MAX),
        bS = new Float32Array(BLIZZARD_MAX), bLen = new Float32Array(BLIZZARD_MAX),
        bPh = new Float32Array(BLIZZARD_MAX);
  const bFront = new Uint8Array(BLIZZARD_MAX);
  for (let i = 0; i < BLIZZARD_MAX; i++) {
    const front = i < BLIZZARD_FRONT;
    bFront[i] = front ? 1 : 0;
    // Seeded across the wide ARCTIC field; other themes wrap into their bounds.
    bX[i] = (Math.random() - 0.5) * 180;
    bY[i] = Math.random() * 24;
    bZ[i] = (Math.random() - 0.5) * 180;
    bV[i] = front ? 0.5 + Math.random() * 0.3 : 0.95 + Math.random() * 0.55;
    bS[i] = front ? 0.13 + Math.random() * 0.06 : 0.045 + Math.random() * 0.02;
    bLen[i] = front ? 0 : 0.4 + Math.random() * 0.45;
    bPh[i] = Math.random() * Math.PI * 2;
  }
  // Layer B sheets: drift state + deterministic pixel-blob cell layout (LCG,
  // snapped to the cell grid so each slab reads as a voxel cluster).
  const shX = new Float32Array(SHEET_MAX), shY = new Float32Array(SHEET_MAX),
        shZ = new Float32Array(SHEET_MAX), shSpd = new Float32Array(SHEET_MAX),
        shPh = new Float32Array(SHEET_MAX);
  const shCells = new Float32Array(SHEET_MAX * SHEET_CELLS * 2);
  const shCellS = new Float32Array(SHEET_MAX * SHEET_CELLS);
  for (let s = 0; s < SHEET_MAX; s++) {
    shX[s] = (Math.random() - 0.5) * 52;
    shY[s] = 0.3 + Math.random() * 1.9;
    shZ[s] = (Math.random() - 0.5) * 30;
    shSpd[s] = 0.7 + Math.random() * 0.6;
    shPh[s] = Math.random() * Math.PI * 2;
  }
  {
    let seed = 1337;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let s = 0; s < SHEET_MAX; s++) {
      for (let c = 0; c < SHEET_CELLS; c++) {
        const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd());
        const o = (s * SHEET_CELLS + c) * 2;
        shCells[o] = Math.round(Math.cos(a) * r * 9 / SHEET_CELL) * SHEET_CELL;
        shCells[o + 1] = Math.round(Math.sin(a) * r * 4.5 / SHEET_CELL) * SHEET_CELL;
        shCellS[s * SHEET_CELLS + c] = 0.7 + rnd() * 0.6;
      }
    }
  }
  // Layer C burst voxels.
  const buX = new Float32Array(BURST_MAX), buY = new Float32Array(BURST_MAX),
        buZ = new Float32Array(BURST_MAX), buVX = new Float32Array(BURST_MAX),
        buVY = new Float32Array(BURST_MAX), buVZ = new Float32Array(BURST_MAX),
        buLife = new Float32Array(BURST_MAX), buMax = new Float32Array(BURST_MAX),
        buSize = new Float32Array(BURST_MAX),
        buR = new Float32Array(BURST_MAX), buG = new Float32Array(BURST_MAX),
        buB = new Float32Array(BURST_MAX);
  const buKind = new Uint8Array(BURST_MAX);
  let burstCursor = 0, dropBudget = 0, burstsAlive = 0;

  // Pool configuration state: re-derived only when the weather entry, the
  // sandbox flag or the tuner multiplier changes (never per frame).
  let curW = null, cfgSandbox = null, cfgMul = -1, cfgTheme = "";
  let precipCount = 0, precipSpeed = 6;
  let sheetActive = 0, sheetEnv = 0;

  function windNow() {
    const w = curW || WEATHER_REGISTRY.CLEAR;
    return tune && tune.windSpeed != null ? tune.windSpeed : (w.wind || 0);
  }

  function configurePrecip(w, mul) {
    const arcticStorm = game.env.theme === "ARCTIC" && w.blizzard ? 2.6 : 1;
    precipCount = Math.min(PRECIP_MAX, Math.round((w.rain || 0) * PRECIP_BASE * (game.sandbox ? PRECIP_SAND_MUL : 1) * arcticStorm * mul));
    precip.count = precipCount;
    precipSpeed = w.speed || (w.snow ? 1.15 : 6 + 5 * (w.rain || 0));
    matPrecip.color.set(w.rainColor || (w.snow ? "#ffffff" : "#bcd7ff"));
    matPrecip.opacity = w.snow ? 0.95 : (w.glow ? 0.85 : 0.5);
    matPrecip.blending = w.glow ? THREE.AdditiveBlending : THREE.NormalBlending;
    const snow = !!w.snow, rise = !!w.rise, meteor = !!w.meteor;
    for (let i = 0; i < PRECIP_MAX; i++) {
      const band = pBand[i];
      // Parallax bands: near band = big + fast, far band = small + slow.
      const bandSize = band === 0 ? 1.3 : band === 1 ? 1.0 : 0.72;
      const bandSpeed = band === 0 ? 1.22 : band === 1 ? 1.0 : 0.82;
      pV[i] = (0.75 + Math.random() * 0.5) * bandSpeed;
      pStyle[i] = meteor ? 2 : (snow || rise ? 1 : 0);
      if (pStyle[i] === 1) pS[i] = (0.055 + Math.random() * 0.075) * bandSize;
      else if (pStyle[i] === 2) pS[i] = (0.1 + Math.random() * 0.08) * bandSize;
      else pS[i] = (0.026 + Math.random() * 0.012) * bandSize;
    }
  }

  function configureSheets(weatherId, w) {
    // Layer B rides storm-class & atmospheric-sweep weathers: SNOWSTORM,
    // HURRICANE, STORM, PETALS (sakura wind mist), EMBERFALL (cinder smoke),
    // and METEORS (heat haze).
    let n = 0;
    if (game.env.theme === "DUSK") n = 0;
    else if (weatherId === "PETALS") n = 12;
    else if (weatherId === "EMBERFALL") n = 10;
    else if (weatherId === "METEORS") n = 5;
    else if (w.blizzard || w.gust) n = 12;
    else if (weatherId === "HURRICANE") n = 14;
    else if (weatherId === "STORM") n = 7;
    sheetActive = n;
    matSheet.color.set(
      weatherId === "PETALS" ? (w.petalColor || "#fbcfe8")
      : weatherId === "EMBERFALL" ? "#ff6a2a"
      : weatherId === "METEORS" ? meteorStyle(game.env.theme).sheet
      : (w.blizzard || w.gust ? "#d9e8f8" : (w.rainColor || "#b8c8da")));
    matSheet.opacity = weatherId === "PETALS" ? 0.095 : weatherId === "EMBERFALL" ? 0.085 : weatherId === "METEORS" ? 0.055 : (game.env.theme === "DUSK" ? 0.045 : 0.075);
  }

  // ---- Layer C emitters (pooled; callers: renderer + this rig) -----------
  function spawnBit(kind, x, y, z, vx, vy, vz, life, size, hex) {
    const i = burstCursor;
    burstCursor = (burstCursor + 1) % BURST_MAX;
    buKind[i] = kind;
    buX[i] = x; buY[i] = y; buZ[i] = z;
    buVX[i] = vx; buVY[i] = vy; buVZ[i] = vz;
    buMax[i] = buLife[i] = life;
    buSize[i] = size;
    tmpColor.set(hex);
    buR[i] = tmpColor.r; buG[i] = tmpColor.g; buB[i] = tmpColor.b;
  }
  // Additive spark cubes — crisp emissive voxels the bloom pass picks up.
  function sparkBurst(x, y, z, hex, n, power) {
    const p = power || 1;
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = (0.8 + Math.random() * 1.8) * p;
      spawnBit(B_SPARK, x + (Math.random() - 0.5) * 0.2, y + Math.random() * 0.15, z + (Math.random() - 0.5) * 0.2,
        Math.cos(ang) * sp, (1.2 + Math.random() * 2.2) * p, Math.sin(ang) * sp,
        0.3 + Math.random() * 0.3, 0.045 + Math.random() * 0.045, hex);
    }
  }
  // Splash droplets kicked up off wet landings (rate-limited by dropBudget).
  function splashDrops(x, z, n, hex) {
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = 0.5 + Math.random() * 1.1;
      spawnBit(B_DROP, x, 0.08, z, Math.cos(ang) * sp, 1.4 + Math.random() * 1.4, Math.sin(ang) * sp,
        0.35 + Math.random() * 0.25, 0.035 + Math.random() * 0.03, hex);
    }
  }
  // Snow kick-up: the head churning loose snow voxels behind it.
  function kickUp(x, z, dirX, dirZ, n) {
    for (let k = 0; k < n; k++) {
      const spread = (Math.random() - 0.5) * 0.9;
      spawnBit(B_KICK, x + (Math.random() - 0.5) * 0.3, 0.06, z + (Math.random() - 0.5) * 0.3,
        dirX * (0.7 + Math.random() * 1.1) + spread, 1.1 + Math.random() * 1.5,
        dirZ * (0.7 + Math.random() * 1.1) + spread,
        0.4 + Math.random() * 0.3, 0.05 + Math.random() * 0.05, "#eef4fb");
    }
  }
  // Chunky debris (death bursts / impacts): tumbling voxels with hard bounces.
  function debrisBurst(x, z, hex, n) {
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = 1.4 + Math.random() * 2.6;
      spawnBit(B_DEBRIS, x, 0.3 + Math.random() * 0.3, z,
        Math.cos(ang) * sp, 2.2 + Math.random() * 2.8, Math.sin(ang) * sp,
        0.7 + Math.random() * 0.5, 0.09 + Math.random() * 0.07, hex);
    }
  }

  // ---- Residue field (one decal slot per ground cell) ------------------
  const resKind = new Uint8Array(GROUND_N);
  const resAmt = new Float32Array(GROUND_N);   // 0..1 intensity/accumulation
  const resY = new Float32Array(GROUND_N);     // surface height (ground=0, rock top)
  let activeRes = 0;

  // ---- Ember spots (transient ignition glow) ---------------------------
  const emberState = Array.from({ length: EMBER_MAX }, () => ({ alive: false, x: 0, y: 0, z: 0, life: 0, maxLife: 1, phase: 0, ci: 0 }));
  let emberCursor = 0;

  // ---- Ground glow flashes ----------------------------------------------
  const flashState = Array.from({ length: FLASH_MAX }, () => ({ alive: false, x: 0, y: 0, z: 0, life: 0, maxLife: 1, size: 1 }));
  let flashCursor = 0;
  let flashBudget = 0;   // flashes allowed per frame (rate limiter)

  // ---- Arena lightning bolts (pooled; no per-frame allocations) ----------
  const cWhite = new THREE.Color("#ffffff");
  const boltCol = new THREE.Color("#22d3ee");
  const boltSlots = Array.from({ length: BOLT_SLOTS }, () => ({
    active: false, t: 0, life: 0.3, n: 0,
    segs: Array.from({ length: BOLT_SEG_MAX }, () => ({ mx: 0, my: 0, mz: 0, len: 1, bright: 1 })),
  }));

  // Active flash tint + power, rebuilt only when the weather entry changes.
  let lastW = null;
  const flashCol = new THREE.Color("#bcd7ff");
  let flashPower = 1;
  function rebuildColors(w) {
    lastW = w;
    cPetal.set(w.petalColor || "#f9a8d4");
    cPetalHi.set(w.petalHiColor || "#fdf2f8");
    const t = TYPE_BY_NAME[w.residue] || 0;
    // worm#220: meteor flash tint rides the theme's meteor style (CYBER neon
    // cyan, GARDEN jade mint, everything else molten orange — the molten
    // value matches FLASH_HEX[scorch], so non-styled themes are unchanged).
    flashCol.set(w.meteor ? meteorStyle(game.env.theme).flash : (FLASH_HEX[t] || w.rainColor || "#bcd7ff"));
    flashPower = w.meteor ? 1.5 : (w.snow ? 0.9 : 1);
  }

  // Precomputed residue colors (no string parsing in the hot path).
  const gridCol = new THREE.Color("#161e38");
  let lastGrid = "";
  // Snow residue reads bright white (Dusk: snow should reflect its whiteness
  // in the lighting) — near-white hi + cool-white lo instead of grey-blue.
  const cSnowHi = new THREE.Color("#ffffff"), cSnowLo = new THREE.Color("#dce9f9");
  const cAsh = new THREE.Color("#9ca3af");
  const cPetal = new THREE.Color("#f9a8d4"), cPetalHi = new THREE.Color("#fdf2f8");
  const cScorch = new THREE.Color("#191310");
  const cLavaCold = new THREE.Color("#3b0d02"), cLavaHot = new THREE.Color("#ff8a3c");
  const cEmber = new THREE.Color("#fbbf24"), cEmberHot = new THREE.Color("#ff7a2f");

  const stats = { landings: 0, flashes: 0, deposits: 0, ignitions: 0, bolts: 0 };

  function rockTop(rk) {
    const j = ((rk.x * 31 + rk.y * 17) % 7) / 7;
    return 0.55 + (1.05 + j * 0.15) / 2;   // matches the renderer's rock draw
  }

  // Sandbox terrain surface at cell (gx, gz): solid block top or the streamed
  function sandboxSurface(gx, gz) {
    const c = cellAt(game.seed, gx, gz, game.chron, game.env.obstacles, game.arch, game.ledger);
    if (!c.solid) return 0;
    // Per-world architecture (worm#83) + World Mutation Ledger (worm#106):
    // structure cells surface at the tower top — embers/flashes ride the
    // generated skyline, not the base block.
    if (c.struct) return c.struct.height;
    if (districtActive(game.env.obstacles) && !hasArchitecture(game.arch)) return towerAt(game.seed, gx, gz).h - 0.02;
    return 0.88 + c.variant * 0.45;
  }

  // True when cell (gx, gz) lies inside the streamed terrain window around
  function inSandWindow(gx, gz) {
    const fx = Math.round(cam.target.x + cx), fz = Math.round(cam.target.z + cz);
    return Math.abs(gx - fx) <= SAND_HALF && Math.abs(gz - fz) <= SAND_HALF;
  }

  function spawnFlash(x, y, z, power) {
    const f = flashState[flashCursor];
    flashCursor = (flashCursor + 1) % FLASH_MAX;
    f.alive = true;
    f.x = x; f.y = y; f.z = z;
    f.maxLife = f.life = 0.3 + Math.random() * 0.18;
    f.size = (0.55 + Math.random() * 0.25) * flashPower * (power || 1);
    stats.flashes++;
  }

  function spawnEmber(x, y, z, life, ci) {
    const e = emberState[emberCursor];
    emberCursor = (emberCursor + 1) % EMBER_MAX;
    e.alive = true;
    e.x = x; e.y = y; e.z = z;
    e.maxLife = e.life = life;
    e.phase = Math.random() * Math.PI * 2;
    e.ci = ci;
    stats.ignitions++;
  }

  function spawnCrater(wx, wy, wz, radius) {
    const i = crCursor;
    crCursor = (crCursor + 1) % CRATER_MAX;
    crX[i] = wx; crY[i] = wy + 0.03; crZ[i] = wz;
    crR[i] = radius;
    const life = 18 + Math.random() * 8;
    crLife[i] = life; crMax[i] = life;
    crErupt[i] = (i % 3 === 0 || Math.random() < 0.35) ? 1 : 0;
    crMagmaT[i] = 1.4 + Math.random() * 2.6;
  }

  function spawnOceanWave(wx, wy, wz, maxR) {
    const i = wvCursor;
    wvCursor = (wvCursor + 1) % WAVE_MAX;
    wvX[i] = wx; wvY[i] = wy; wvZ[i] = wz;
    wvMaxR[i] = maxR;
    const life = 1.6 + Math.random() * 0.6;
    wvLife[i] = life; wvMax[i] = life;
  }

  // ---- Public hooks (called from the renderer's rain updater) -----------

  // A falling particle hit a surface at world (wx, wz).
  function onLand(wx, wz, w) {
    stats.landings++;
    if (w !== lastW) rebuildColors(w);
    const gx = Math.round(wx + cx), gz = Math.round(wz + cz);
    if (game.sandbox) {
      // Sandbox: the surface is the streamed terrain, not the arena board.
      if (!inSandWindow(gx, gz)) return;
      const surfY = sandboxSurface(gx, gz);
      if (w.splash && !w.flash && flashBudget > 0 && Math.random() < 0.55) {
        flashBudget--;
        spawnFlash(wx, surfY + 0.05, wz);
      }
      if (w.meteor && Math.random() < 0.7) spawnEmber(wx, surfY + 0.08, wz, 1.6 + Math.random() * 1.2, 1);
      // worm#221: VOLCANO island craters + coastal ocean waves/flooding.
      if (w.meteor && game.env.theme === "ARCTIC") {
        const rcx0 = game.worm && game.worm.head ? Math.round(game.worm.head.x) - cx : 0;
        const rcz0 = game.worm && game.worm.head ? Math.round(game.worm.head.y) - cz : 0;
        if (surfY === 0 && (Math.abs(wx - rcx0) > 10.5 || Math.abs(wz - rcz0) > 7.5)) {
          spawnOceanWave(wx, surfY + 0.08, wz, 9.5 + Math.random() * 4.5);
          splashDrops(wx, wz, 10, "#a5f3fc");
          if (onOceanImpact) onOceanImpact(wx, wz);
        }
      }
      if (w.meteor && game.env.theme === "VOLCANO") {
        const rcx0 = game.worm && game.worm.head ? Math.round(game.worm.head.x) - cx : 0;
        const rcz0 = game.worm && game.worm.head ? Math.round(game.worm.head.y) - cz : 0;
        if (surfY === 0 && (Math.abs(wx - rcx0) > 10.5 || Math.abs(wz - rcz0) > 7.5)) {
          spawnOceanWave(wx, -0.15, wz, 7.5 + Math.random() * 3.0);
          splashDrops(wx, wz, 8, "#7ca6b4");
          if (onOceanImpact) onOceanImpact(wx, wz);
        } else {
          spawnCrater(wx, surfY, wz, 0.78 + Math.random() * 0.55);
        }
      }
      // worm#218: meteor landings feed the voxel-debris blast lane (the rig
      // owns the rate limiter; this seam stays a pure call-out).
      if (w.meteor && onMeteorImpact) onMeteorImpact(wx, wz);
      // worm#221: strike-class weather (VOLCANO LAVARAIN blobs) physically
      // strikes the surface through the debris lane — the rig validates the
      // effective `strikes` flag, rate-limits, and writes the damage.
      if (w.strikes && onWeatherStrike) onWeatherStrike(wx, wz);
      // Reactive-floor residue (issue #62): world-coordinate tile tint via the
      // trail field, same per-kind reads as the arena decals.
      if (w.residue && trail) trail.depositResidue(gx, gz, w.residue);
      return;
    }
    const onBoard = gx >= 0 && gx < COLS && gz >= 0 && gz < ROWS;
    let surfY = -0.5;               // off-board: the horizon plane
    if (onBoard) {
      surfY = 0;
      const rocks = game.rocks;
      for (let r = 0; r < rocks.length; r++) {
        if (rocks[r].x === gx && rocks[r].y === gz) { surfY = rockTop(rocks[r]); break; }
      }
    }
    // Residue deposit (ground/rock top faces only).
    if (onBoard && w.residue) {
      const t = TYPE_BY_NAME[w.residue];
      if (t) {
        const i = gz * COLS + gx;
        const step = t === T_PETALS ? 0.24 : 0.13;
        if (resKind[i] !== t) { resKind[i] = t; resAmt[i] = Math.min(1, resAmt[i] + Math.max(0.34, step)); }
        else resAmt[i] = Math.min(1, resAmt[i] + step);
        resY[i] = surfY;
        activeRes = 1;
        stats.deposits++;
      }
    }
    // Ground light-up at the impact point (rate-limited; meteors hit harder).
    if (w.splash && !w.flash && flashBudget > 0 && Math.random() < 0.55) {
      flashBudget--;
      spawnFlash(wx, surfY + 0.05, wz);
    }
    // Meteor impacts also leave a brief ember glow on the scorch.
    if (w.meteor && Math.random() < 0.7) spawnEmber(wx, surfY + 0.08, wz, 1.6 + Math.random() * 1.2, 1);
    // worm#221: VOLCANO arena island craters vs surrounding ocean wave impacts.
    if (w.meteor && game.env.theme === "VOLCANO") {
      if (!onBoard) {
        spawnOceanWave(wx, -0.42, wz, 7.5 + Math.random() * 3.0);
        splashDrops(wx, wz, 8, "#7ca6b4");
        if (onOceanImpact) onOceanImpact(wx, wz);
      } else {
        spawnCrater(wx, surfY, wz, 0.78 + Math.random() * 0.55);
      }
    }
    // ARCTIC meteors fracture the ice sea: icy tidal rings race outward from
    // every off-board impact around the observatory coast.
    if (w.meteor && game.env.theme === "ARCTIC" && !onBoard) {
      spawnOceanWave(wx, 0.10, wz, 9.5 + Math.random() * 4.5);
      splashDrops(wx, wz, 10, "#a5f3fc");
      sparkBurst(wx, 0.22, wz, "#7dd3fc", 5, 1.1);
      if (onOceanImpact) onOceanImpact(wx, wz);
    }
  }

  // A rising particle touched back down at the floor (ember fall / fireflies):
  // brief ignition glow spots that fade — no spreading fire sim. Positions are
  // clamped onto the board so the glow always lands on a surface.
  function onSettle(wx, wz, w) {
    if (w.residue !== "ember") return;
    if (w !== lastW) rebuildColors(w);
    if (game.sandbox) {
      // No board clamping in sandbox — settle where the ember actually is,
      // on the terrain surface, and only inside the rendered window.
      const gx = Math.round(wx + cx), gz = Math.round(wz + cz);
      if (!inSandWindow(gx, gz)) return;
      if (Math.random() < 0.55) spawnEmber(wx, sandboxSurface(gx, gz) + 0.08, wz, 1.3 + Math.random() * 1.4, 0);
      return;
    }
    const gx = Math.min(COLS - 1, Math.max(0, Math.round(wx + cx)));
    const gz = Math.min(ROWS - 1, Math.max(0, Math.round(wz + cz)));
    if (Math.random() < 0.55) spawnEmber(gx - cx, 0.08, gz - cz, 1.3 + Math.random() * 1.4, 0);
  }

  // Lightning strike (called by the renderer exactly when it fires the global
  function fireBolt() {
    const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
    if (!w.flash) return;
    let b = null;
    for (const s of boltSlots) if (!s.active) { b = s; break; }
    if (!b) return;
    // Color resolution mirrors the sky rig: the weather's rainColor when it
    // has one (hurricane steel), else the theme's head accent (cyan on
    // CYBER, orange on VOLCANO, green on MATRIX...), lifted toward white.
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    boltCol.set(w.rainColor || pal.head || "#22d3ee").lerp(cWhite, 0.45);
    let ix, iz, surfY = 0;
    if (game.sandbox) {
      // Sandbox: strike near the head, not at the old arena board — the
      // storm belongs to the world the worm is exploring.
      const head = game.worm && game.worm[0];
      if (!head) return;
      const gx = head.x + (((Math.random() * 41) | 0) - 20);
      const gz = head.y + (((Math.random() * 41) | 0) - 20);
      ix = gx - cx; iz = gz - cz;
      surfY = sandboxSurface(gx, gz);
    } else {
      const gx = (Math.random() * COLS) | 0, gz = (Math.random() * ROWS) | 0;
      ix = gx - cx; iz = gz - cz;
      const rocks = game.rocks;
      for (let r = 0; r < rocks.length; r++) {
        if (rocks[r].x === gx && rocks[r].y === gz) { surfY = rockTop(rocks[r]); break; }
      }
    }
    const topY = 12.5 + Math.random() * 1.5;
    const nMain = 9 + ((Math.random() * 3) | 0);
    b.n = 0;
    let px = ix + (Math.random() - 0.5) * 2.5, pz = iz + (Math.random() - 0.5) * 2.5;
    const jitter = 0.9;
    for (let s = 0; s < nMain && b.n < BOLT_SEG_MAX; s++) {
      const y0 = topY + (surfY - topY) * (s / nMain);
      const y1 = topY + (surfY - topY) * ((s + 1) / nMain);
      const nx = s === nMain - 1 ? ix : px + (Math.random() - 0.5) * 2 * jitter;
      const nz = s === nMain - 1 ? iz : pz + (Math.random() - 0.5) * 2 * jitter;
      const seg = b.segs[b.n++];
      seg.mx = (px + nx) / 2; seg.my = (y0 + y1) / 2; seg.mz = (pz + nz) / 2;
      seg.len = Math.hypot(nx - px, y1 - y0, nz - pz) + 0.05;
      seg.bright = 0.6 + Math.random() * 0.4;
      px = nx; pz = nz;
    }
    // 1-2 short branches kicking out from mid-column.
    const nBr = 1 + ((Math.random() * 2) | 0);
    for (let br = 0; br < nBr; br++) {
      const src = b.segs[1 + ((Math.random() * Math.max(1, nMain - 2)) | 0)];
      let bx = src.mx, by = src.my, bz = src.mz;
      const dirX = Math.random() < 0.5 ? -1 : 1, dirZ = (Math.random() - 0.5) * 2;
      const nSeg = 3 + ((Math.random() * 2) | 0);
      for (let s = 0; s < nSeg && b.n < BOLT_SEG_MAX; s++) {
        const nx = bx + dirX * (0.5 + Math.random() * 0.7);
        const nz = bz + dirZ * (0.4 + Math.random() * 0.6);
        const ny = by - (0.6 + Math.random() * 0.9);
        const seg = b.segs[b.n++];
        seg.mx = (bx + nx) / 2; seg.my = (by + ny) / 2; seg.mz = (bz + nz) / 2;
        seg.len = Math.hypot(nx - bx, ny - by, nz - bz) + 0.04;
        seg.bright = 0.4 + Math.random() * 0.35;
        bx = nx; by = ny; bz = nz;
      }
    }
    b.active = true;
    b.t = 0;
    b.life = 0.24 + Math.random() * 0.1;   // ~0.15-0.3s: brief, quick fade
    stats.bolts++;
    // Ground light-up at the impact point — the bolt's own landing glow.
    spawnFlash(ix, surfY + 0.05, iz, 2.4);
    // Impact spark cubes: crisp emissive voxels the bloom threshold picks up.
    sparkBurst(ix, surfY + 0.25, iz, "#" + boltCol.getHexString(), 6, 1.2);
  }

  // ---- Layer updates (called from update(); allocation-free) -------------

  // Layer A: dense precipitation. Per-band parallax (size/speed set at
  function updatePrecip(dt, ts) {
    if (!precipCount) return;
    const w = curW || WEATHER_REGISTRY.CLEAR;
    const snow = !!w.snow, rise = !!w.rise, meteor = !!w.meteor;
    const wind = windNow();
    const rcx = cam.target.x, rcz = cam.target.z;
    // ARCTIC snowstorms blanket the whole polar map, not just the board-ring.
    const arcticWide = game.env.theme === "ARCTIC" && w.blizzard;
    const halfX = arcticWide ? 78 : (game.sandbox ? SAND_HALF : COLS / 2 + 9);
    const halfZ = arcticWide ? 85 : (game.sandbox ? SAND_HALF : ROWS / 2 + 7);
    for (let i = 0; i < precipCount; i++) {
      let vx = 0;
      if (rise) {
        // Ascending luminous motes (ember fall, fireflies): slow climb with
        // a gentle wander, recycled at the floor.
        pY[i] += pV[i] * precipSpeed * dt;
        pX[i] += Math.sin(ts * 0.0016 + pPh[i]) * 0.5 * dt;
        pZ[i] += Math.cos(ts * 0.0011 + pPh[i] * 1.7) * 0.35 * dt;
        if (pY[i] > 12.5) {
          pY[i] = 0.15;
          pX[i] = rcx + (Math.random() - 0.5) * 2 * halfX;
          pZ[i] = rcz + (Math.random() - 0.5) * 2 * halfZ;
          onSettle(pX[i], pZ[i], w);
        }
      } else {
        pY[i] -= pV[i] * precipSpeed * dt;
        if (snow) {
          if (wind) {
            // Wind-driven slant + gusting horizontal drive from layered sines.
            const g = Math.sin(ts * 0.0007 + pPh[i]) * 0.5 + Math.sin(ts * 0.0023 + pPh[i] * 2.7) * 0.5;
            vx = wind * (0.62 + 0.38 * g);
            pX[i] += vx * dt;
            pZ[i] += wind * 0.34 * g * dt;
          }
          pX[i] += Math.sin(ts * 0.0016 + pPh[i]) * 0.5 * dt;
          pZ[i] += Math.cos(ts * 0.0011 + pPh[i] * 1.7) * 0.35 * dt;
        } else if (meteor) {
          pX[i] += 2.6 * dt;
          pZ[i] += 0.9 * dt;
          vx = 2.6;
        } else {
          pX[i] += 0.6 * dt;
          vx = 0.6;
        }
        if (pY[i] < 0.06) {
          onLand(pX[i], pZ[i], w);
          // Layer C hook: splash droplets kick up off wet landings.
          if (w.splash && dropBudget > 0 && Math.random() < 0.3) {
            dropBudget--;
            splashDrops(pX[i], pZ[i], 1 + ((Math.random() * 2) | 0), w.rainColor || "#bcd7ff");
          }
          pY[i] = arcticWide ? 10 + Math.random() * 13 : 8.5 + Math.random() * 4.5;
          pX[i] = rcx + (Math.random() - 0.5) * 2 * halfX;
          pZ[i] = rcz + (Math.random() - 0.5) * 2 * halfZ;
        }
      }
      if (pX[i] > rcx + halfX) pX[i] = rcx - halfX; else if (pX[i] < rcx - halfX) pX[i] = rcx + halfX;
      if (pZ[i] > rcz + halfZ) pZ[i] = rcz - halfZ; else if (pZ[i] < rcz - halfZ) pZ[i] = rcz + halfZ;
      dummy.position.set(pX[i], pY[i], pZ[i]);
      const st = pStyle[i];
      if (st === 1) {
        // Flakes / rising motes: crisp cubes, no stretch.
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(pS[i], pS[i], pS[i]);
      } else if (st === 2) {
        // Meteor chunks: blocky, slightly elongated down-range.
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(pS[i], 0.18 + 0.12 * pV[i], pS[i]);
      } else {
        // Streaks: velocity-aligned stretch, leaning into the drift.
        const fall = pV[i] * precipSpeed;
        dummy.rotation.set(0, 0, Math.atan2(-vx, fall));
        dummy.scale.set(pS[i], (0.5 + 0.35 * pV[i]) * (0.7 + 0.6 * (precipSpeed / 11)), pS[i]);
      }
      dummy.updateMatrix();
      precip.setMatrixAt(i, dummy.matrix);
    }
    precip.instanceMatrix.needsUpdate = true;
  }

  // Layer A (storm): the dedicated SNOWSTORM blizzard volume — soft front
  // flakes plus wind-sheared streaks leaning into the gust, running alongside
  // the light-snow flakes for multi-layer depth.
  function updateBlizzard(dt, ts) {
    const w = curW || WEATHER_REGISTRY.CLEAR;
    if (!w.blizzard) {
      if (blizzard.count) blizzard.count = 0;
      return;
    }
    const wind = windNow();
    const rcx = cam.target.x, rcz = cam.target.z;
    // ARCTIC: a map-wide whiteout (the largest blizzard field in the game).
    const arctic = game.env.theme === "ARCTIC";
    const halfX = arctic ? 78 : (game.sandbox ? SAND_HALF : COLS / 2 + 9);
    const halfZ = arctic ? 85 : (game.sandbox ? SAND_HALF : ROWS / 2 + 7);
    const g0 = Math.sin(ts * 0.0007) * 0.5 + Math.sin(ts * 0.0023) * 0.5;
    const drive = wind * (0.62 + 0.38 * g0) + (w.gust || 0) * g0 * 1.4;
    const stormN = arctic ? BLIZZARD_MAX : 900;
    blizzard.count = stormN;
    for (let i = 0; i < stormN; i++) {
      const front = bFront[i] === 1;
      const fall = bV[i] * precipSpeed;
      bY[i] -= fall * dt;
      const shear = front ? 0.5 : 1.25;
      bX[i] += (drive * shear + Math.sin(ts * 0.0016 + bPh[i]) * 0.5) * dt;
      bZ[i] += (Math.cos(ts * 0.0011 + bPh[i] * 1.7) * 0.35 + drive * 0.22) * dt;
      if (bY[i] < 0.06) {
        onLand(bX[i], bZ[i], w);
        bY[i] = arctic ? 10 + Math.random() * 14 : 8.5 + Math.random() * 5.5;
        bX[i] = rcx + (Math.random() - 0.5) * 2 * halfX;
        bZ[i] = rcz + (Math.random() - 0.5) * 2 * halfZ;
      }
      if (bX[i] > rcx + halfX) bX[i] = rcx - halfX; else if (bX[i] < rcx - halfX) bX[i] = rcx + halfX;
      if (bZ[i] > rcz + halfZ) bZ[i] = rcz - halfZ; else if (bZ[i] < rcz - halfZ) bZ[i] = rcz + halfZ;
      dummy.position.set(bX[i], bY[i], bZ[i]);
      if (front) {
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(bS[i], bS[i], bS[i]);
      } else {
        // Streak elongated along the wind vector, leaning into the gust.
        dummy.rotation.set(0, 0, Math.atan2(drive * shear, fall));
        dummy.scale.set(bS[i], bLen[i], bS[i]);
      }
      dummy.updateMatrix();
      blizzard.setMatrixAt(i, dummy.matrix);
    }
    blizzard.instanceMatrix.needsUpdate = true;
  }

  // Layer B: drifting sheets/squalls. Each sheet is a blob of grid-snapped
  function updateSheets(dt, ts) {
    const want = sheetActive > 0 ? 1 : 0;
    sheetEnv += (want - sheetEnv) * (1 - Math.exp(-dt * 2.2));
    if (sheetEnv < 0.01) {
      sheetEnv = 0;
      if (sheets.count) sheets.count = 0;
      return;
    }
    if (sheetEnv > 0.99) sheetEnv = 1;
    const w = curW || WEATHER_REGISTRY.CLEAR;
    const wind = windNow();
    const g0 = Math.sin(ts * 0.0007) * 0.5 + Math.sin(ts * 0.0023) * 0.5;
    const drive = wind * 1.1 + (w.gust || 0) * g0 * 2.2;
    const rcx = cam.target.x, rcz = cam.target.z;
    const halfX = game.sandbox ? SAND_HALF : COLS / 2 + 9;
    const halfZ = game.sandbox ? SAND_HALF : ROWS / 2 + 7;
    const spanX = halfX + 4, spanZ = halfZ + 3;
    const envStep = Math.max(0.25, Math.round(sheetEnv * 4) / 4);
    let inst = 0;
    for (let s = 0; s < sheetActive; s++) {
      shX[s] += drive * shSpd[s] * dt;
      shZ[s] += drive * 0.18 * shSpd[s] * dt;
      if (shX[s] > rcx + spanX) shX[s] -= spanX * 2; else if (shX[s] < rcx - spanX) shX[s] += spanX * 2;
      if (shZ[s] > rcz + spanZ) shZ[s] -= spanZ * 2; else if (shZ[s] < rcz - spanZ) shZ[s] += spanZ * 2;
      // Quantized position + bob: motion steps on the voxel grid.
      const xq = Math.round(shX[s] / SHEET_STEP) * SHEET_STEP;
      const zq = Math.round(shZ[s] / SHEET_STEP) * SHEET_STEP;
      const yq = Math.round((shY[s] + Math.sin(ts * 0.0009 + shPh[s]) * 0.22) / 0.1) * 0.1;
      // Stepped per-sheet pulse (breathing), gated by the stepped envelope.
      const pulse = Math.round((0.75 + 0.25 * Math.sin(ts * 0.0013 + shPh[s])) * envStep * 4) / 4;
      const base = s * SHEET_CELLS;
      for (let c = 0; c < SHEET_CELLS; c++) {
        const o = (base + c) * 2;
        const sc = SHEET_CELL * shCellS[base + c] * pulse * (1 + Math.max(0, g0) * 0.25);
        dummy.position.set(xq + shCells[o], yq, zq + shCells[o + 1]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(sc, sc * 0.5, sc);
        dummy.updateMatrix();
        sheets.setMatrixAt(inst++, dummy.matrix);
      }
    }
    sheets.count = inst;
    sheets.instanceMatrix.needsUpdate = true;
  }

  // Persistent DUSK valley ground-mist ribbons around the cliff base & valley cottages.
  function updateDuskMist(dt, ts) {
    const active = game.env.theme === "DUSK" && !game.sandbox;
    if (!active) {
      if (duskMist.visible || duskMist.count) {
        duskMist.visible = false;
        duskMist.count = 0;
      }
      return;
    }
    const weatherKey = game.env.weather || "CLEAR";
    const recolor = weatherKey !== duskMistWeather;
    duskMistWeather = weatherKey;
    const st = DUSK_MIST_STYLES[weatherKey] || DUSK_MIST_STYLES.CLEAR;
    const blend = 1 - Math.exp(-Math.min(0.25, dt || 0.016) * 2.4);
    duskMistOp += (st.op - duskMistOp) * blend;
    duskMistLift += (st.lift - duskMistLift) * blend;
    duskMistCol.set(st.color);
    duskMistWarm.set(st.warm);
    if (duskMist.setColorAt) matDuskMist.color.set(0xffffff);
    else matDuskMist.color.copy(duskMistCol);
    matDuskMist.opacity = duskMistOp;
    const t = ts * 0.001;
    const usePlane = !!THREE.PlaneGeometry;
    for (let i = 0; i < DUSK_MIST_N; i++) {
      const ang = dmAng[i] + t * dmSpd[i] * st.spd;
      const rad = dmRad[i] + Math.sin(t * 0.24 + dmPh[i]) * 2.2;
      const wx = Math.cos(ang) * rad;
      const wz = Math.sin(ang) * rad;
      // Keep every mist ribbon strictly below the plateau top (y=0); upper wisps stay outside cliff edge.
      const wy = Math.min(-2.2, dmY[i] + duskMistLift + Math.sin(t * 0.35 + dmPh[i]) * 0.42);
      const pulse = 0.92 + 0.12 * Math.sin(t * 0.42 + dmPh[i] * 1.3);
      dummy.position.set(wx, wy, wz);
      if (usePlane) {
        // Euler XYZ: pitch flat onto XZ first, then yaw around local Z (world Y).
        dummy.rotation.set(-Math.PI / 2, 0, -ang + Math.PI / 2);
        dummy.scale.set(dmW[i] * pulse, dmD[i] * pulse, 1);
      } else {
        dummy.rotation.set(0, -ang + Math.PI / 2, 0);
        dummy.scale.set(dmW[i] * pulse, 0.18, dmD[i] * pulse);
      }
      dummy.updateMatrix();
      duskMist.setMatrixAt(i, dummy.matrix);
      if (recolor && duskMist.setColorAt) {
        const tierShade = dmTier[i] === 0 ? 0.90 : (dmTier[i] === 1 ? 0.98 : 1.06);
        const warmK = Math.max(0, Math.min(1, (wx / 70 + 0.35) * 0.72));
        tmpColor.copy(duskMistCol).lerp(duskMistWarm, warmK).multiplyScalar(tierShade);
        duskMist.setColorAt(i, tmpColor);
      }
    }
    duskMist.visible = true;
    duskMist.count = DUSK_MIST_N;
    duskMist.instanceMatrix.needsUpdate = true;
    if (recolor && duskMist.instanceColor) duskMist.instanceColor.needsUpdate = true;
  }

  // Layer C: burst voxels — gravity per kind, floor bounce (dust parity),
  // shrink-with-life, tumble for debris. Sparks go to the additive mesh,
  // droplets/kick-up/debris to the per-instance-color bits mesh.
  function updateBursts(dt) {
    let si = 0, bi = 0, alive = 0;
    for (let i = 0; i < BURST_MAX; i++) {
      if (buLife[i] <= 0) continue;
      buLife[i] -= dt;
      if (buLife[i] <= 0) continue;
      alive++;
      const kind = buKind[i];
      const grav = kind === B_SPARK ? -5.5 : kind === B_DROP ? -9 : kind === B_KICK ? -7 : -8.5;
      buVY[i] += grav * dt;
      buX[i] += buVX[i] * dt;
      buY[i] += buVY[i] * dt;
      buZ[i] += buVZ[i] * dt;
      const half = buSize[i] * 0.5;
      if (buY[i] < half && buVY[i] < 0) {
        buY[i] = half;
        buVY[i] *= kind === B_DEBRIS ? -0.45 : -0.38;
        buVX[i] *= 0.82;
        buVZ[i] *= 0.82;
      }
      const k = buLife[i] / buMax[i];
      const sc = buSize[i] * (0.35 + 0.65 * Math.min(1, k + 0.25));
      dummy.position.set(buX[i], buY[i], buZ[i]);
      if (kind === B_DEBRIS) dummy.rotation.set(buLife[i] * 5 + i, buLife[i] * 7, 0);
      else dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      tmpColor.setRGB(buR[i], buG[i], buB[i]);
      if (kind === B_SPARK) {
        sparks.setMatrixAt(si, dummy.matrix);
        sparks.setColorAt(si, tmpColor);
        si++;
      } else {
        bits.setMatrixAt(bi, dummy.matrix);
        bits.setColorAt(bi, tmpColor);
        bi++;
      }
    }
    sparks.count = si;
    bits.count = bi;
    burstsAlive = alive;
    if (si) { sparks.instanceMatrix.needsUpdate = true; if (sparks.instanceColor) sparks.instanceColor.needsUpdate = true; }
    if (bi) { bits.instanceMatrix.needsUpdate = true; if (bits.instanceColor) bits.instanceColor.needsUpdate = true; }
  }

  // ---- Signature Weather Spectacles (AURORA, EMBERFALL, PETALS, FIREFLIES, METEORS) ----
  // Allocation-free per frame. Each weather gets its own unmistakable 3D
  // silhouette plus a CYBER-unique visual twist when game.env.theme === "CYBER".
  function updateSpectacles(dt, ts) {
    const wid = game.env.weather;
    const w = effectiveWeather(game.env.theme, wid);
    const petalPal = w.petalPalette || PETAL_PAL;
    const isCyber = game.env.theme === "CYBER";
    const fireflyPal = w.fireflyPalette || (isCyber ? CYBER_FIREFLY_PAL : FIREFLY_PAL);
    const t = ts * 0.001;
    const rcx = cam.target.x, rcz = cam.target.z;
    const halfX = game.sandbox ? SAND_HALF * 0.85 : COLS / 2 + 12;
    const halfZ = game.sandbox ? SAND_HALF * 0.85 : ROWS / 2 + 10;
    let si = 0, pi = 0, hpi = 0, mri = 0, mhi = 0, mgi = 0, nri = 0, mai = 0, mwi = 0;
    if (wid !== "METEORS" || meteorSandboxSnap !== !!game.sandbox) {
      meteorAnchored = false;
      meteorSandboxSnap = !!game.sandbox;
    }
    if (wid !== "AURORA" || auroraSandboxSnap !== !!game.sandbox) {
      auroraAnchored = false;
      auroraSandboxSnap = !!game.sandbox;
    }

    if (wid === "AURORA") {
      // Distant sky-anchored aurora curtains (100% independent of the worm:
      // fixed at world origin in Arena, anchored once on entering AURORA in
      // Sandbox, high behind the horizon with zero foreground streaks/lines).
      if (!auroraAnchored) {
        auroraAnchorX = game.sandbox ? rcx : 0;
        auroraAnchorZ = game.sandbox ? rcz : 0;
        auroraAnchored = true;
      }
      const skyX = auroraAnchorX;
      const skyZ = auroraAnchorZ;
      const sceneBreath = 0.5 + 0.5 * Math.sin(t * 0.55);
      const nwCenter = -0.66;
      for (let r = 0; r < AURORA_RIBBONS.length; r++) {
        const rb = AURORA_RIBBONS[r];
        for (let c = 0; c < rb.cols && si < SPEC_MAX - 2; c++) {
          const u = c / (rb.cols - 1);
          const ang = nwCenter + (u - 0.5) * rb.arc;
          const wave = Math.sin(ang * 5.0 + t * (0.34 + r * 0.08) + r * 2.1) * 4.0
                     + Math.cos(ang * 9.5 - t * 0.48 + r) * 1.5;
          const rr = rb.radius + wave;
          const wx = skyX + Math.sin(ang) * rr;
          const wz = skyZ - Math.cos(ang) * rr;
          const breath = 0.5 + 0.5 * Math.sin(ang * 6.0 - t * 0.75 + r * 1.7);
          const colH = rb.hBase + breath * rb.hAmp;
          const edgeFade = Math.sin(u * Math.PI);
          const bright = (0.28 + 0.50 * breath) * edgeFade * rb.gain;
          if (bright < 0.04) continue;
          if (isCyber) {
            SPEC_COL_A.set(0x22d3ee);
            SPEC_COL_B.set(0xec4899);
            const split = 0.5 + 0.5 * Math.sin(ang * 2.1 + t * 0.4 + r * 1.3);
            tmpColor.copy(SPEC_COL_A).lerp(SPEC_COL_B, split * 0.6 + sceneBreath * 0.4);
          } else {
            SPEC_COL_A.set(0x10b981);
            SPEC_COL_B.set(0x22d3ee);
            SPEC_COL_C.set(0xa855f7);
            const hp = (((u * 1.5 + t * 0.08 + r * 0.3) % 1) + 1) % 1;
            if (hp < 0.5) tmpColor.copy(SPEC_COL_A).lerp(SPEC_COL_B, hp * 2);
            else tmpColor.copy(SPEC_COL_B).lerp(SPEC_COL_C, (hp - 0.5) * 2);
          }

          const segW = (rb.arc * rb.radius / rb.cols) * 1.15;
          dummy.position.set(wx, rb.yBase + colH * 0.5, wz);
          dummy.rotation.set(0, -ang, 0);
          dummy.scale.set(segW, colH, 0.55);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.copy(tmpColor).multiplyScalar(bright * 0.42);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;

          // Soft glowing lower ionization rim
          dummy.position.set(wx, rb.yBase + 0.55, wz);
          dummy.scale.set(segW * 1.05, 1.15, 0.55);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.copy(tmpColor).lerp(cWhite, 0.22).multiplyScalar(bright * 0.78);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
        }
      }
    } else if (wid === "EMBERFALL") {
      // Dense helical volcanic updraft embers with glowing velocity-stretched
      // trails + frequent ground cinder pops. CYBER twist: occasional plasma arcs.
      const wind = windNow();
      emberPopTimer -= dt;
      if (emberPopTimer <= 0) {
        emberPopTimer = 0.18 + Math.random() * 0.24;
        const px = rcx + (Math.random() - 0.5) * halfX * 1.5;
        const pz = rcz + (Math.random() - 0.5) * halfZ * 1.5;
        const popCol = (isCyber && Math.random() < 0.22) ? (Math.random() < 0.5 ? "#22d3ee" : "#ec4899") : "#ff6a2a";
        sparkBurst(px, 0.25, pz, popCol, 5, 1.05);
        spawnFlash(px, 0.06, pz, 1.55);
        // worm#221: cinder pops physically chip whatever they land on in
        // strike-declared themes (VOLCANO) — the debris rig rate-limits and
        // writes the real-time DAMAGE through the L1 lane.
        if (curW && curW.strikes && onWeatherStrike) onWeatherStrike(px, pz);
      }
      for (let i = 0; i < EMBER_SPEC_N && si < SPEC_MAX - 1; i++) {
        esY[i] += esV[i] * dt;
        const ang = t * (1.8 + (i % 5) * 0.25) + esPh[i];
        const vx = wind * 0.85 + Math.cos(ang) * esRad[i] * 1.15;
        const vz = Math.sin(ang) * esRad[i] * 0.95;
        esX[i] += vx * dt;
        esZ[i] += vz * dt;
        if (esY[i] > 14.0) {
          esY[i] = 0.12 + Math.random() * 0.45;
          esX[i] = rcx + (Math.random() - 0.5) * 2 * halfX;
          esZ[i] = rcz + (Math.random() - 0.5) * 2 * halfZ;
          onSettle(esX[i], esZ[i], curW || WEATHER_REGISTRY.EMBERFALL);
        }
        if (esX[i] > rcx + halfX) esX[i] -= halfX * 2; else if (esX[i] < rcx - halfX) esX[i] += halfX * 2;
        if (esZ[i] > rcz + halfZ) esZ[i] -= halfZ * 2; else if (esZ[i] < rcz - halfZ) esZ[i] += halfZ * 2;

        const heat = Math.max(0.24, 1 - esY[i] / 14.5);
        const flicker = 0.65 + 0.35 * Math.sin(t * 14 + esPh[i] * 5);
        const cyberSpark = isCyber && (i % 5 === 0);
        if (cyberSpark) {
          SPEC_COL_C.set((i & 1) ? 0x22d3ee : 0xec4899).multiplyScalar(flicker * (0.7 + 0.55 * heat));
        } else {
          SPEC_COL_C.set(EMBER_PAL[i % EMBER_PAL.length]).multiplyScalar(flicker * (0.55 + 0.95 * heat));
        }
        const sz = (0.068 + (i % 4) * 0.024) * (0.65 + 0.5 * heat);
        const len = 0.30 + esV[i] * 0.16;
        dummy.position.set(esX[i], esY[i], esZ[i]);
        dummy.rotation.set(0, 0, Math.atan2(-vx, esV[i]));
        dummy.scale.set(sz, len, sz);
        dummy.updateMatrix();
        specMesh.setMatrixAt(si, dummy.matrix);
        specMesh.setColorAt(si, SPEC_COL_C);
        si++;
      }
    } else if (wid === "PETALS") {
      // Blizzard-density sakura sweep using notched cupped 3D petal geometry
      // (860 instances matching SNOWSTORM scale) + street eddies + CYBER
      // subtle holographic phase-out on grounded petals.
      const gust = Math.sin(t * 0.78) * 2.4 + Math.cos(t * 1.9) * 1.2;
      const windX = 4.6 + gust;
      const loX = rcx - halfX, loZ = rcz - halfZ;
      const spanX = halfX * 2, spanZ = halfZ * 2;
      const petalCap = game.env.theme === "DUSK" ? 420 : PETAL_MAX;
      for (let i = 0; i < petalCap; i++) {
        const eddy = ptEddy[i] === 1;
        if (eddy) {
          const ang = t * (2.8 + (i % 5) * 0.25) + ptPh[i];
          ptX[i] += (Math.cos(ang) * 2.7 + windX * 0.58) * dt;
          ptZ[i] += (Math.sin(ang) * 2.7 + 0.65) * dt;
          ptY[i] = 0.20 + Math.abs(Math.sin(t * 1.7 + ptPh[i])) * 1.75;
        } else {
          ptY[i] -= ptV[i] * dt;
          ptX[i] += (windX + Math.sin(t * 2.1 + ptPh[i]) * 1.35) * dt;
          ptZ[i] += (1.55 + Math.cos(t * 1.45 + ptPh[i] * 1.7) * 1.05 + gust * 0.42) * dt;
          if (ptY[i] < 0.08) {
            onLand(ptX[i], ptZ[i], curW || WEATHER_REGISTRY.PETALS);
            ptY[i] = 8.5 + Math.random() * 5.5;
            ptX[i] = rcx + (Math.random() - 0.5) * 2 * halfX;
            ptZ[i] = rcz + (Math.random() - 0.5) * 2 * halfZ;
          }
        }
        if (ptX[i] > rcx + halfX) ptX[i] -= spanX; else if (ptX[i] < rcx - halfX) ptX[i] += spanX;
        if (ptZ[i] > rcz + halfZ) ptZ[i] -= spanZ; else if (ptZ[i] < rcz - halfZ) ptZ[i] += spanZ;

        const sc = (eddy ? 0.36 : 0.28) + (i % 4) * 0.048;
        dummy.position.set(ptX[i], ptY[i], ptZ[i]);
        dummy.rotation.set(t * 2.7 + ptPh[i], t * 3.5 + i, Math.sin(t * 2.2 + ptPh[i]) * 1.45);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();

        const holoPetal = isCyber && (i % 4 === 0) && hpi < PETAL_MAX - 96;
        if (holoPetal) {
          holoPetalMesh.setMatrixAt(hpi, dummy.matrix);
          SPEC_COL_C.set((i & 1) ? 0xec4899 : 0x22d3ee).multiplyScalar(0.85);
          holoPetalMesh.setColorAt(hpi, SPEC_COL_C);
          hpi++;
        } else if (pi < PETAL_MAX) {
          petalMesh.setMatrixAt(pi, dummy.matrix);
          SPEC_COL_C.set(petalPal[i % petalPal.length]);
          petalMesh.setColorAt(pi, SPEC_COL_C);
          pi++;
        }
      }
      // CYBER subtle artificial-spring ground phase-out: grounded sakura petals
      // linger flat across streets, then subtly flicker-phase out in cyan/pink.
      if (isCyber) {
        for (let g = 0; g < 96 && hpi < PETAL_MAX; g++) {
          const ph = ffPh[g];
          const cyc = (t * 0.34 + ph) % 1;
          const phasing = cyc > 0.65;
          const flick = phasing ? ((((t * 18 + g * 7) | 0) & 1) ? (1 - (cyc - 0.65) / 0.35) : 0.12) : 0.68;
          const gx = loX + (((ffX[g] - loX) % spanX) + spanX) % spanX;
          const gz = loZ + (((ffZ[g] - loZ) % spanZ) + spanZ) % spanZ;
          dummy.position.set(gx, 0.038 + (phasing ? (cyc - 0.65) * 0.18 : 0), gz);
          dummy.rotation.set(-Math.PI / 2, ph * 3, 0);
          const gs = 0.36 * (phasing ? Math.max(0.15, 1 - (cyc - 0.65) * 2.1) : 1);
          dummy.scale.set(gs, gs, gs);
          dummy.updateMatrix();
          holoPetalMesh.setMatrixAt(hpi, dummy.matrix);
          SPEC_COL_C.set(phasing ? 0x22d3ee : 0xf472b6).multiplyScalar(flick);
          holoPetalMesh.setColorAt(hpi, SPEC_COL_C);
          hpi++;
        }
      }
    } else if (wid === "FIREFLIES") {
      // 260 clean floating bioluminescent fireflies + soft halos (no messy
      const spanX = halfX * 2, spanZ = halfZ * 2;
      for (let i = 0; i < FIREFLY_N && si < SPEC_MAX - 2; i++) {
        if (ffX[i] > rcx + halfX) ffX[i] -= spanX; else if (ffX[i] < rcx - halfX) ffX[i] += spanX;
        if (ffZ[i] > rcz + halfZ) ffZ[i] -= spanZ; else if (ffZ[i] < rcz - halfZ) ffZ[i] += spanZ;

        const isDrone = isCyber && (i % 6 === 0);
        const ph = ffPh[i];
        const fq = ffFreq[i];
        let wx, wy, wz;
        if (isDrone) {
          const qt = Math.floor(t * 2.2 + ph) * 0.45;
          wx = ffX[i] + Math.sin(qt * 1.3 + ph) * ffRad[i] * 1.2;
          wz = ffZ[i] + Math.cos(qt * 0.9 + ph * 1.4) * ffRad[i] * 1.2;
          wy = ffY[i] + Math.sin(t * 2.0 + ph) * 0.35;
        } else {
          wx = ffX[i] + Math.sin(t * 0.55 * fq + ph) * ffRad[i];
          wz = ffZ[i] + Math.sin(t * 0.85 * fq + ph * 1.7) * ffRad[i] * 0.85;
          wy = ffY[i] + Math.sin(t * 0.9 + ph * 2.1) * 0.55;
        }
        const wave = 0.5 + 0.5 * Math.sin(t * 0.9 + wx * 0.14 + wz * 0.14);
        const rawPulse = 0.5 + 0.5 * Math.sin(t * fq * 1.65 + ph);
        const pulse = 0.18 + 0.82 * Math.pow(rawPulse, isDrone ? 2 : 3) * (0.65 + 0.35 * wave);
        const colHex = fireflyPal[i % fireflyPal.length];

        // Bright floating firefly core (delicate wisps in DUSK, no chunky cubes)
        const isDusk = game.env.theme === "DUSK";
        const coreS = (isDusk ? 0.068 : 0.135) * (0.7 + (isDusk ? 0.6 : 0.7) * pulse);
        dummy.position.set(wx, wy, wz);
        dummy.rotation.set(0, isDrone ? t * 3 + i : 0, 0);
        dummy.scale.set(coreS, coreS, coreS);
        dummy.updateMatrix();
        specMesh.setMatrixAt(si, dummy.matrix);
        SPEC_COL_C.set(colHex).lerp(cWhite, pulse * (isDusk ? 0.35 : 0.45)).multiplyScalar((isDusk ? 0.55 : 0.65) + pulse * (isDusk ? 1.05 : 1.35));
        specMesh.setColorAt(si, SPEC_COL_C);
        si++;

        // Soft additive glow halo
        if (pulse > 0.18 && si < SPEC_MAX) {
          const haloS = coreS * (isDusk ? (2.1 + pulse * 1.1) : (3.0 + pulse * 2.2));
          dummy.scale.set(haloS, haloS, haloS);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.set(colHex).multiplyScalar(pulse * (isDusk ? 0.24 : 0.38));
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
        }
      }
    } else if (wid === "METEORS") {
      // Hurricane-style independent background horizon landmark: a colossal
      const ms = meteorStyle(game.env.theme);
      const natural = !!ms.natural;
      const rockMesh = natural ? naturalRockMesh : meteorRockMesh;
      const rockMat = natural ? matNaturalRock : matMeteorRock;
      const rockPal = ms.rockPal || BASALT_PAL;
      if (!meteorAnchored) {
        meteorAnchorX = game.sandbox ? rcx : 0;
        meteorAnchorZ = game.sandbox ? rcz : 0;
        meteorAnchored = true;
      }
      const bx0 = meteorAnchorX + METEOR_POS.x;
      const by0 = METEOR_POS.y;
      const bz0 = meteorAnchorZ + METEOR_POS.z;
      const spinY = t * 0.08;
      const spinX = 0.24 + t * 0.03;

      // 1. Giant sculpted rock ball (constant shape, slow majestic axial rotation)
      if (rockMat.emissive) rockMat.emissive.set(ms.rockEmissive);
      rockMat.emissiveIntensity = ms.rockEmissiveI;
      dummy.position.set(bx0, by0, bz0);
      dummy.rotation.set(spinX, spinY, 0.15);
      dummy.scale.set(METEOR_R, METEOR_R * 0.96, METEOR_R);
      dummy.updateMatrix();
      SPEC_COL_C.set(ms.rock);
      if (natural) {
        naturalRockMesh.setMatrixAt(nri, dummy.matrix);
        naturalRockMesh.setColorAt(nri, SPEC_COL_C);
        nri++;
      } else {
        meteorRockMesh.setMatrixAt(mri, dummy.matrix);
        meteorRockMesh.setColorAt(mri, SPEC_COL_C);
        mri++;
      }

      // 2 & 3. CYBER/molten keep the holographic wireframe shell + orbital scan
      // rings; natural GARDEN meteors replace them with a luminous green spirit aura.
      const holoPulse = 0.5 + 0.5 * Math.sin(t * 0.85);
      if (natural) {
        if (mai + 1 < METEOR_AURA_MAX) {
          dummy.position.set(bx0, by0, bz0);
          dummy.rotation.set(spinX * 0.6, spinY * 0.5, 0.1);
          const a1 = METEOR_R * (1.07 + 0.025 * holoPulse);
          dummy.scale.set(a1 * 1.12, a1 * 0.88, a1);
          dummy.updateMatrix();
          meteorAuraMesh.setMatrixAt(mai, dummy.matrix);
          SPEC_COL_A.set(ms.holoA); SPEC_COL_B.set(ms.holoB);
          SPEC_COL_C.copy(SPEC_COL_A).lerp(SPEC_COL_B, holoPulse * 0.5).multiplyScalar(0.55);
          meteorAuraMesh.setColorAt(mai, SPEC_COL_C);
          mai++;

          dummy.position.set(bx0, by0 - 0.3, bz0);
          dummy.rotation.set(spinX * 0.4, -spinY * 0.35, 0.25);
          const a2 = METEOR_R * (1.20 + 0.04 * (1 - holoPulse));
          dummy.scale.set(a2 * 1.14, a2 * 0.92, a2 * 1.04);
          dummy.updateMatrix();
          meteorAuraMesh.setMatrixAt(mai, dummy.matrix);
          SPEC_COL_C.set(ms.shell).multiplyScalar(0.28 + 0.12 * holoPulse);
          meteorAuraMesh.setColorAt(mai, SPEC_COL_C);
          mai++;
        }
      } else {
        dummy.position.set(bx0, by0, bz0);
        dummy.rotation.set(spinX, spinY, 0.15);
        dummy.scale.set(METEOR_R * 1.032, METEOR_R * 0.992, METEOR_R * 1.032);
        dummy.updateMatrix();
        meteorHoloMesh.setMatrixAt(mhi, dummy.matrix);
        SPEC_COL_A.set(ms.holoA); SPEC_COL_B.set(ms.holoB);
        SPEC_COL_C.copy(SPEC_COL_A).lerp(SPEC_COL_B, holoPulse * 0.55);
        meteorHoloMesh.setColorAt(mhi, SPEC_COL_C);
        mhi++;

        // Subtle outer holographic projection shell (theme shell color)
        dummy.position.set(bx0, by0 - 0.5, bz0);
        dummy.rotation.set(spinX * 0.7, -spinY * 0.5, 0.3);
        dummy.scale.set(METEOR_R * 1.11, METEOR_R * 1.06, METEOR_R * 1.11);
        dummy.updateMatrix();
        meteorHoloMesh.setMatrixAt(mhi, dummy.matrix);
        SPEC_COL_C.set(ms.shell).multiplyScalar(0.48 + 0.18 * holoPulse);
        meteorHoloMesh.setColorAt(mhi, SPEC_COL_C);
        mhi++;

        // 3. Crisp counter-rotating holographic scan/containment rings (hurricane style)
        for (let r = 0; r < 4; r++) {
          const rr = METEOR_R * (r === 3 ? 1.10 : 1.22 + r * 0.13);
          const dir = (r & 1) ? -1 : 1;
          dummy.position.set(bx0, by0 + (r === 3 ? -METEOR_R * 0.22 : 0), bz0);
          dummy.rotation.set(
            r === 3 ? Math.PI * 0.5 + 0.18 : (0.95 + r * 0.36),
            t * (0.14 + r * 0.04) * dir + r * 1.1,
            r * 0.48);
          dummy.scale.set(rr, rr, rr);
          dummy.updateMatrix();
          meteorRingMesh.setMatrixAt(mgi, dummy.matrix);
          SPEC_COL_C.set(ms.rings[r]).multiplyScalar(r === 3 ? ms.ringInnerMul : 1.0);
          meteorRingMesh.setColorAt(mgi, SPEC_COL_C);
          mgi++;
        }
      }

      // 4. 20 Steady orbiting rock debris chunks around the giant rock ball
      for (let i = 0; i < ORBIT_DEB_N && (natural ? nri : mri) < METEOR_ROCK_MAX; i++) {
        const a = odAng[i] + t * odW[i];
        dummy.position.set(
          bx0 + Math.cos(a) * odRad[i],
          by0 + odY[i] + Math.sin(t * 0.6 + i) * 0.6,
          bz0 + Math.sin(a) * odRad[i]);
        dummy.rotation.set(t * 0.5 + i, t * 0.7 + i * 2, i);
        const ds = odSz[i];
        const rx = natural ? (0.86 + ((i * 37) % 10) * 0.04) : 1.0;
        const ry = natural ? (0.70 + ((i * 53) % 10) * 0.035) : 0.85;
        const rz = natural ? (0.84 + ((i * 71) % 10) * 0.04) : 1.08;
        dummy.scale.set(ds * rx, ds * ry, ds * rz);
        dummy.updateMatrix();
        SPEC_COL_C.set(rockPal[i % rockPal.length]);
        if (natural) {
          naturalRockMesh.setMatrixAt(nri, dummy.matrix);
          naturalRockMesh.setColorAt(nri, SPEC_COL_C);
          nri++;
        } else {
          meteorRockMesh.setMatrixAt(mri, dummy.matrix);
          meteorRockMesh.setColorAt(mri, SPEC_COL_C);
          mri++;
        }
      }

      // 5. 6 Slowly falling background rock meteors along the distant sky
      //    (anchored to meteorAnchorX/Z, matching the giant horizon rock)
      const nwAngle = -0.66;
      for (let i = 0; i < BG_METEOR_N && (natural ? nri : mri) < METEOR_ROCK_MAX && (natural ? mwi < METEOR_AURA_MAX : si < SPEC_MAX - 4); i++) {
        const cyc = (t * (0.036 + (i % 3) * 0.009) + bgmPh[i]) % 1;
        const env = cyc < 0.08 ? cyc / 0.08 : (cyc > 0.86 ? Math.max(0, 1 - (cyc - 0.86) / 0.14) : 1);
        const a = nwAngle + bgmAng[i];
        const dd = bgmDist[i];
        const bx = meteorAnchorX + Math.sin(a) * dd + cyc * 9.5;
        const bz = meteorAnchorZ - Math.cos(a) * dd + cyc * 6.5;
        const by = 32.0 - cyc * 28.0;
        const bs = bgmSize[i] * env;
        dummy.position.set(bx, by, bz);
        dummy.rotation.set(t * 0.6 + i, t * 0.9 + i * 2, i);
        dummy.scale.set(bs * (natural ? 1.12 : 1.0), bs * (natural ? 0.82 : 0.9), bs * (natural ? 0.96 : 1.06));
        dummy.updateMatrix();
        SPEC_COL_C.set(rockPal[i % rockPal.length]);
        if (natural) {
          naturalRockMesh.setMatrixAt(nri, dummy.matrix);
          naturalRockMesh.setColorAt(nri, SPEC_COL_C);
          nri++;
          if (mai < METEOR_AURA_MAX) {
            dummy.scale.set(bs * 1.48, bs * 1.28, bs * 1.48);
            dummy.updateMatrix();
            meteorAuraMesh.setMatrixAt(mai, dummy.matrix);
            SPEC_COL_C.set(ms.bowA).multiplyScalar(0.55 * env);
            meteorAuraMesh.setColorAt(mai, SPEC_COL_C);
            mai++;
          }
          if (mwi < METEOR_AURA_MAX) {
            const tsOff = bs * 1.8;
            dummy.position.set(bx - tsOff * 0.42, by + tsOff * 0.92, bz - tsOff * 0.3);
            dummy.rotation.set(0, 0, -0.4);
            dummy.scale.set(bs * 1.15, bs * 4.2, bs * 1.15);
            dummy.updateMatrix();
            meteorWakeMesh.setMatrixAt(mwi, dummy.matrix);
            SPEC_COL_C.set(ms.trailA).multiplyScalar(0.65 * env);
            meteorWakeMesh.setColorAt(mwi, SPEC_COL_C);
            mwi++;
          }
        } else {
          meteorRockMesh.setMatrixAt(mri, dummy.matrix);
          meteorRockMesh.setColorAt(mri, SPEC_COL_C);
          mri++;
          for (let seg = 0; seg < 3 && si < SPEC_MAX; seg++) {
            const tsOff = seg * bs * 1.15;
            dummy.position.set(bx - tsOff * 0.42, by + tsOff * 0.92, bz - tsOff * 0.3);
            dummy.rotation.set(0, 0, -0.4);
            const sc = bs * (1.12 - seg * 0.24);
            dummy.scale.set(sc * 0.56, sc * (seg === 0 ? 0.95 : 1.75), sc * 0.56);
            dummy.updateMatrix();
            specMesh.setMatrixAt(si, dummy.matrix);
            {
              const swap = ms.trailParity && (i & 1);
              const lead = swap ? ms.trailB : ms.trailA;
              const tail = swap ? ms.trailA : ms.trailB;
              SPEC_COL_C.set(seg === 0 ? ms.trailCore : seg === 1 ? lead : tail)
                .multiplyScalar((ms.trailBase - seg * ms.trailStep) * env);
            }
            specMesh.setColorAt(si, SPEC_COL_C);
            si++;
          }
        }
      }

      // 6. 14 Uncluttered sculpted falling rock meteors
      const loX = rcx - halfX, loZ = rcz - halfZ;
      const spanX = halfX * 2, spanZ = halfZ * 2;
      for (let i = 0; i < FAST_METEOR_N && (natural ? nri : mri) < METEOR_ROCK_MAX && (natural ? mwi < METEOR_AURA_MAX : si < SPEC_MAX - 2); i++) {
        const sp = fmSpd[i];
        fmX[i] += sp * 0.52 * dt;
        fmY[i] -= sp * 0.85 * dt;
        fmZ[i] += sp * 0.24 * dt;
        if (fmY[i] < 0.15) {
          onLand(fmX[i], fmZ[i], curW || WEATHER_REGISTRY.METEORS);
          const impCol = (i & 1) ? ms.sparkB : ms.sparkA;
          sparkBurst(fmX[i], 0.25, fmZ[i], impCol, 5, 1.15);
          fmY[i] = 11.5 + Math.random() * 6.5;
          fmX[i] = rcx + (Math.random() - 0.5) * 2 * halfX - 4;
          fmZ[i] = rcz + (Math.random() - 0.5) * 2 * halfZ - 2;
        }
        if (fmX[i] > rcx + halfX) fmX[i] -= spanX; else if (fmX[i] < loX) fmX[i] += spanX;
        if (fmZ[i] > rcz + halfZ) fmZ[i] -= spanZ; else if (fmZ[i] < loZ) fmZ[i] += spanZ;

        const sz = fmSz[i];
        // Sculpted tumbling rock core (natural boulders get per-rock irregular
        // proportions so no two falling stones read as identical spheres).
        dummy.position.set(fmX[i], fmY[i], fmZ[i]);
        dummy.rotation.set(t * 2.4 + i, t * 3.1 + i * 2, i);
        if (natural) {
          const rx = 0.88 + ((i * 29) % 10) * 0.045;
          const ry = 0.72 + ((i * 43) % 10) * 0.036;
          const rz = 0.85 + ((i * 61) % 10) * 0.042;
          dummy.scale.set(sz * rx, sz * ry, sz * rz);
          dummy.updateMatrix();
          naturalRockMesh.setMatrixAt(nri, dummy.matrix);
          SPEC_COL_C.set(rockPal[i % rockPal.length]);
          naturalRockMesh.setColorAt(nri, SPEC_COL_C);
          nri++;
        } else {
          dummy.scale.set(sz, sz * 0.88, sz * 1.06);
          dummy.updateMatrix();
          meteorRockMesh.setMatrixAt(mri, dummy.matrix);
          SPEC_COL_C.set(rockPal[i % rockPal.length]);
          meteorRockMesh.setColorAt(mri, SPEC_COL_C);
          mri++;
        }

        const leanZ = Math.atan2(-0.52, -0.85);
        if (natural) {
          // Soft green spirit aura around the real falling stone
          if (mai < METEOR_AURA_MAX) {
            dummy.position.set(fmX[i], fmY[i], fmZ[i]);
            dummy.rotation.set(0, 0, leanZ);
            dummy.scale.set(sz * 1.55, sz * 1.45, sz * 1.55);
            dummy.updateMatrix();
            meteorAuraMesh.setMatrixAt(mai, dummy.matrix);
            SPEC_COL_C.set((i & 1) ? ms.bowB : ms.bowA).lerp(cWhite, ms.bowLerp * 0.5).multiplyScalar(ms.bowMul * 0.78);
            meteorAuraMesh.setColorAt(mai, SPEC_COL_C);
            mai++;
          }
          // Tapered jade comet wake (smooth cone, never a boxy cube)
          dummy.position.set(fmX[i] - 0.52 * 1.35, fmY[i] + 0.85 * 1.35, fmZ[i] - 0.24 * 1.35);
          dummy.rotation.set(0, 0, leanZ);
          dummy.scale.set(sz * 0.95, 2.2 + sz * 4.0, sz * 0.95);
          dummy.updateMatrix();
          meteorWakeMesh.setMatrixAt(mwi, dummy.matrix);
          SPEC_COL_C.set((i & 1) ? ms.wakeB : ms.wakeA).multiplyScalar(ms.wakeMul * 0.85);
          meteorWakeMesh.setColorAt(mwi, SPEC_COL_C);
          mwi++;
        } else {
          // Holographic plasma bow-glow around the falling rock
          dummy.position.set(fmX[i], fmY[i], fmZ[i]);
          dummy.rotation.set(0, 0, leanZ);
          dummy.scale.set(sz * 1.45, sz * 1.65, sz * 1.45);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.set((i & 1) ? ms.bowB : ms.bowA).lerp(cWhite, ms.bowLerp).multiplyScalar(ms.bowMul);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
          // Sleek trailing re-entry wake
          dummy.position.set(fmX[i] - 0.52 * 1.25, fmY[i] + 0.85 * 1.25, fmZ[i] - 0.24 * 1.25);
          dummy.scale.set(sz * 0.48, 2.0 + sz * 3.8, sz * 0.48);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.set((i & 1) ? ms.wakeB : ms.wakeA).multiplyScalar(ms.wakeMul);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
        }
      }
    }

    specMesh.count = si;
    petalMesh.count = pi;
    holoPetalMesh.count = hpi;
    meteorRockMesh.count = mri;
    meteorHoloMesh.count = mhi;
    meteorRingMesh.count = mgi;
    naturalRockMesh.count = nri;
    meteorAuraMesh.count = mai;
    meteorWakeMesh.count = mwi;
    if (si) { specMesh.instanceMatrix.needsUpdate = true; if (specMesh.instanceColor) specMesh.instanceColor.needsUpdate = true; }
    if (pi) { petalMesh.instanceMatrix.needsUpdate = true; if (petalMesh.instanceColor) petalMesh.instanceColor.needsUpdate = true; }
    if (hpi) { holoPetalMesh.instanceMatrix.needsUpdate = true; if (holoPetalMesh.instanceColor) holoPetalMesh.instanceColor.needsUpdate = true; }
    if (mri) { meteorRockMesh.instanceMatrix.needsUpdate = true; if (meteorRockMesh.instanceColor) meteorRockMesh.instanceColor.needsUpdate = true; }
    if (mhi) { meteorHoloMesh.instanceMatrix.needsUpdate = true; if (meteorHoloMesh.instanceColor) meteorHoloMesh.instanceColor.needsUpdate = true; }
    if (mgi) { meteorRingMesh.instanceMatrix.needsUpdate = true; if (meteorRingMesh.instanceColor) meteorRingMesh.instanceColor.needsUpdate = true; }
    if (nri) { naturalRockMesh.instanceMatrix.needsUpdate = true; if (naturalRockMesh.instanceColor) naturalRockMesh.instanceColor.needsUpdate = true; }
    if (mai) { meteorAuraMesh.instanceMatrix.needsUpdate = true; if (meteorAuraMesh.instanceColor) meteorAuraMesh.instanceColor.needsUpdate = true; }
    if (mwi) { meteorWakeMesh.instanceMatrix.needsUpdate = true; if (meteorWakeMesh.instanceColor) meteorWakeMesh.instanceColor.needsUpdate = true; }

    // Volcanic craters (worm#221): cool/repair over time and occasionally erupt
    // molten magma + sparks from active spots. Cleared if theme leaves VOLCANO.
    let cri = 0;
    const isVolcano = game.env.theme === "VOLCANO";
    for (let i = 0; i < CRATER_MAX; i++) {
      if (crLife[i] <= 0) continue;
      if (!isVolcano) { crLife[i] = 0; continue; }
      crLife[i] -= dt;
      if (crLife[i] <= 0) { crLife[i] = 0; continue; }
      const k = crLife[i] / crMax[i];
      const sc = crR[i] * (0.35 + 0.65 * Math.min(1, k * 2.2));
      if (crErupt[i] && k > 0.25) {
        crMagmaT[i] -= dt;
        if (crMagmaT[i] <= 0) {
          crMagmaT[i] = 2.6 + Math.random() * 3.2;
          spawnEmber(crX[i], crY[i] + 0.10, crZ[i], 1.6 + Math.random() * 1.2, 1);
          sparkBurst(crX[i], crY[i] + 0.14, crZ[i], "#ff5a1f", 6, 1.25);
        }
      }
      dummy.position.set(crX[i], crY[i], crZ[i]);
      dummy.rotation.set(-Math.PI * 0.5, 0, i * 0.7);
      dummy.scale.set(sc, sc, 1);
      dummy.updateMatrix();
      craterRimMesh.setMatrixAt(cri, dummy.matrix);
      SPEC_COL_C.set(0x2a201f).multiplyScalar(0.75 + 0.25 * k);
      craterRimMesh.setColorAt(cri, SPEC_COL_C);
      craterPoolMesh.setMatrixAt(cri, dummy.matrix);
      const pulse = 0.72 + 0.28 * Math.sin(t * 4.2 + i * 1.7);
      SPEC_COL_C.set(k > 0.45 ? 0xff451f : 0xdc2626).multiplyScalar(k * pulse);
      craterPoolMesh.setColorAt(cri, SPEC_COL_C);
      cri++;
    }
    craterRimMesh.count = cri;
    craterPoolMesh.count = cri;
    if (cri) {
      craterRimMesh.instanceMatrix.needsUpdate = true;
      if (craterRimMesh.instanceColor) craterRimMesh.instanceColor.needsUpdate = true;
      craterPoolMesh.instanceMatrix.needsUpdate = true;
      if (craterPoolMesh.instanceColor) craterPoolMesh.instanceColor.needsUpdate = true;
    }

    // Ocean shockwave rings (worm#221): volcanic surf + ARCTIC ice-sea surges.
    const waveTheme = isVolcano ? "VOLCANO" : (game.env.theme === "ARCTIC" ? "ARCTIC" : null);
    let wvi = 0;
    for (let i = 0; i < WAVE_MAX; i++) {
      if (wvLife[i] <= 0) continue;
      if (!waveTheme) { wvLife[i] = 0; continue; }
      wvLife[i] -= dt;
      if (wvLife[i] <= 0) { wvLife[i] = 0; continue; }
      const p = 1 - wvLife[i] / wvMax[i];
      const rad = 0.8 + p * wvMaxR[i];
      dummy.position.set(wvX[i], wvY[i], wvZ[i]);
      dummy.rotation.set(-Math.PI * 0.5, 0, 0);
      dummy.scale.set(rad, rad, 1);
      dummy.updateMatrix();
      oceanWaveMesh.setMatrixAt(wvi, dummy.matrix);
      SPEC_COL_C.set(waveTheme === "ARCTIC" ? 0x7dd3fc : 0x7ca6b4).multiplyScalar((1 - p) * (waveTheme === "ARCTIC" ? 1.15 : 0.95));
      oceanWaveMesh.setColorAt(wvi, SPEC_COL_C);
      wvi++;
    }
    oceanWaveMesh.count = wvi;
    if (wvi) {
      oceanWaveMesh.instanceMatrix.needsUpdate = true;
      if (oceanWaveMesh.instanceColor) oceanWaveMesh.instanceColor.needsUpdate = true;
    }
  }

  // ---- Per-frame update --------------------------------------------------
  function update(dt, ts) {
    flashBudget = 5;
    dropBudget = 4;   // Layer C splash-droplet budget per frame

    // Weather/tuner config diff: re-derive pool counts, styles and sheet
    // activity only when the weather entry, sandbox flag or tuner particle
    // multiplier changes — never per frame.
    const w = effectiveWeather(game.env.theme, game.env.weather);
    const mul = tune && tune.particleMul != null ? tune.particleMul : 1;
    if (w !== curW || game.sandbox !== cfgSandbox || mul !== cfgMul || game.env.theme !== cfgTheme) {
      const prevRes = curW && curW.residue;
      const themeChanged = game.env.theme !== cfgTheme;
      curW = w; cfgSandbox = game.sandbox; cfgMul = mul; cfgTheme = game.env.theme;
      rebuildColors(w);
      configurePrecip(w, mul);
      configureSheets(game.env.weather, w);
      // Clear stale DUSK residue patches (e.g. lingering SNOW/PETALS tiles) cleanly on weather switch.
      if (activeRes && (game.env.theme === "DUSK" || themeChanged) && w.residue !== prevRes) {
        resKind.fill(0);
        resAmt.fill(0);
        activeRes = 0;
      }
    }

    // Residue decay.
    if (activeRes) {
      let any = 0;
      for (let i = 0; i < GROUND_N; i++) {
        const k = resKind[i];
        if (!k) continue;
        any = 1;
        resAmt[i] -= dt / LIFE[k];
        if (resAmt[i] <= 0) { resKind[i] = 0; resAmt[i] = 0; }
      }
      activeRes = any;
    }

    // Compaction: write live residue decals into the matte/glow meshes.
    let mi = 0, gi = 0;
    const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
    if (pal.grid !== lastGrid) { lastGrid = pal.grid; gridCol.set(pal.grid); }
    const rocks = game.rocks;
    for (let i = 0; i < GROUND_N; i++) {
      const k = resKind[i];
      if (!k || resAmt[i] <= 0.015) continue;
      const a = resAmt[i];
      const gx = i % COLS, gz = (i / COLS) | 0;
      let sy = resY[i];
      if (sy > 0.4) {
        // Residue perched on a rock: drop it if the rock is gone.
        let here = false;
        for (let r = 0; r < rocks.length; r++) if (rocks[r].x === gx && rocks[r].y === gz) { here = true; break; }
        if (!here) { resKind[i] = 0; resAmt[i] = 0; continue; }
      }
      const wx = gx - cx, wz = gz - cz;
      const hsh = ((gx * 73856093) ^ (gz * 19349663)) >>> 0;
      // Carry lift: residue on the far (non-neon) side of the arena gets a
      // brightness boost so the wet treatment carries there too (Dusk review).
      const lift = 1 + CARRY_GAIN[k] * carry[i];
      dummy.rotation.set(0, 0, 0);
      if (k === T_LAVA) {
        // Cooling puddle: bright orange when fresh, dark as amt decays.
        const fl = 0.82 + 0.18 * Math.sin(ts * 0.02 + (hsh % 97));
        tmpColor.copy(cLavaCold).lerp(cLavaHot, Math.min(1, a * 1.15)).multiplyScalar(fl);
        dummy.position.set(wx, sy + 0.028 + a * 0.03, wz);
        dummy.scale.set(0.9, 0.05 + a * 0.06, 0.9);
        dummy.updateMatrix();
        glow.setMatrixAt(gi, dummy.matrix);
        glow.setColorAt(gi, tmpColor);
        gi++;
      } else {
        let sx, sz;
        if (k === T_WET) {
          tmpColor.copy(gridCol).multiplyScalar((0.32 + 0.1 * (1 - a)) * lift);
          sx = sz = 0.94; sy += 0.02; dummy.scale.set(sx, 0.04, sz);
        } else if (k === T_SNOW) {
          // Accumulation builds up: taller + whiter as amt grows.
          tmpColor.copy(cSnowLo).lerp(cSnowHi, a).multiplyScalar(lift);
          sx = sz = 0.95; dummy.scale.set(sx, 0.035 + a * 0.16, sz);
          dummy.position.set(wx, sy + dummy.scale.y / 2, wz);
          dummy.updateMatrix();
          matte.setMatrixAt(mi, dummy.matrix);
          matte.setColorAt(mi, tmpColor);
          mi++;
          continue;
        } else if (k === T_ASH) {
          tmpColor.copy(cAsh).multiplyScalar((0.5 + 0.5 * a) * lift);
          sx = sz = 0.92; dummy.scale.set(sx, 0.035, sz);
        } else if (k === T_PETALS) {
          tmpColor.copy(cPetal).lerp(cPetalHi, ((hsh >> 3) % 100) / 140).multiplyScalar(lift);
          sx = sz = 0.4 + 0.34 * (((hsh >> 5) % 100) / 100);
          dummy.scale.set(sx, 0.03, sz);
        } else { // scorch
          tmpColor.copy(cScorch).multiplyScalar(0.8 + 0.2 * a);
          sx = sz = 0.88; dummy.scale.set(sx, 0.035, sz);
        }
        dummy.position.set(wx, sy + dummy.scale.y / 2 + 0.005, wz);
        dummy.updateMatrix();
        matte.setMatrixAt(mi, dummy.matrix);
        matte.setColorAt(mi, tmpColor);
        mi++;
      }
    }
    // Ember spots: flicker + fade.
    for (let e = 0; e < EMBER_MAX; e++) {
      const s = emberState[e];
      if (!s.alive) continue;
      s.life -= dt;
      if (s.life <= 0) { s.alive = false; continue; }
      const k = s.life / s.maxLife;
      const fl = 0.6 + 0.4 * Math.sin(ts * 0.03 + s.phase);
      tmpColor.copy(s.ci === 1 ? cEmberHot : cEmber).multiplyScalar(fl * (0.4 + 0.6 * k));
      const sc = 0.05 + 0.07 * k;
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, sc * 0.6, sc);
      dummy.updateMatrix();
      glow.setMatrixAt(gi, dummy.matrix);
      glow.setColorAt(gi, tmpColor);
      gi++;
    }

    // Ground glow flashes: expand + fade flat on the surface (additive quads,
    // brightness decays quadratically — a quick light-up, then gone, matching
    // the floor ripple's energy decay).
    let fi = 0;
    for (let f = 0; f < FLASH_MAX; f++) {
      const p = flashState[f];
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; continue; }
      const k = p.life / p.maxLife;          // 1 at impact → 0 at fade-out
      const sc = p.size * (1.75 - k * 1.15); // patch grows as it dims
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, 0.02, sc);
      dummy.updateMatrix();
      flash.setMatrixAt(fi, dummy.matrix);
      tmpColor.copy(flashCol).multiplyScalar(k * k * 0.9);
      flash.setColorAt(fi, tmpColor);
      fi++;
    }

    // Arena bolts: double-blink envelope then quick fade (synced with the
    // renderer's global flash spike, which fires them).
    let bi = 0;
    for (const b of boltSlots) {
      if (!b.active) continue;
      b.t += dt;
      if (b.t > b.life) { b.active = false; continue; }
      const t = b.t;
      const blink = t < 0.05 ? 1 : t < 0.1 ? 0.15 : t < 0.17 ? 0.9 : 1;
      const fade = t < b.life * 0.55 ? 1 : Math.max(0, 1 - (t - b.life * 0.55) / (b.life * 0.45));
      const env = blink * fade;
      for (let s = 0; s < b.n; s++) {
        const sg = b.segs[s];
        dummy.position.set(sg.mx, sg.my, sg.mz);
        dummy.rotation.set(0, 0, 0);
        const th = 0.11 * (0.5 + env * 0.5);
        dummy.scale.set(th, sg.len * 1.12, th);
        dummy.updateMatrix();
        boltMesh.setMatrixAt(bi, dummy.matrix);
        tmpColor.copy(boltCol).multiplyScalar(env * sg.bright);
        boltMesh.setColorAt(bi, tmpColor);
        bi++;
      }
    }
    boltMesh.count = bi;

    // Multi-layer voxel particle rig (worm#60): precipitation, blizzard
    // volume, drifting sheets, burst voxels, and signature weather spectacles.
    updatePrecip(dt, ts);
    updateBlizzard(dt, ts);
    updateSheets(dt, ts);
    updateDuskMist(dt, ts);
    updateBursts(dt);
    updateSpectacles(dt, ts);

    matte.count = mi;
    glow.count = gi;
    flash.count = fi;
    if (mi) { matte.instanceMatrix.needsUpdate = true; if (matte.instanceColor) matte.instanceColor.needsUpdate = true; }
    if (gi) { glow.instanceMatrix.needsUpdate = true; if (glow.instanceColor) glow.instanceColor.needsUpdate = true; }
    if (fi) { flash.instanceMatrix.needsUpdate = true; if (flash.instanceColor) flash.instanceColor.needsUpdate = true; }
    if (bi) { boltMesh.instanceMatrix.needsUpdate = true; if (boltMesh.instanceColor) boltMesh.instanceColor.needsUpdate = true; }
  }

  // ---- Debug snapshot (probe-only; allocation is fine outside hot path) --
  function debug() {
    const byType = { wet: 0, snow: 0, lava: 0, ash: 0, petals: 0, scorch: 0 };
    let residue = 0, emberAlive = 0, flashAlive = 0, farCells = 0;
    let boltsActive = 0, boltSegs = 0;
    let carrySum = 0, carryN = 0, carryNear = 0, carryFar = 0;
    for (const b of boltSlots) if (b.active) { boltsActive++; boltSegs += b.n; }
    // Coverage audit: residue cells farther than 8 from the worm head —
    // weather must mark the whole world, not a worm-shaped patch.
    let hx = 0, hy = 0;
    if (game.worm && game.worm.length) { hx = game.worm[0].x; hy = game.worm[0].y; }
    for (let i = 0; i < GROUND_N; i++) {
      const k = resKind[i];
      if (!k || resAmt[i] <= 0.015) continue;
      residue++;
      byType[TYPE_NAME[k]]++;
      carrySum += carry[i]; carryN++;
      if (carry[i] < 0.1) carryNear++;
      else if (carry[i] > 0.5) carryFar++;
      const dx = (i % COLS) - hx, dz = ((i / COLS) | 0) - hy;
      if (dx * dx + dz * dz > 64) farCells++;
    }
    for (const e of emberState) if (e.alive) emberAlive++;
    for (const p of flashState) if (p.alive) flashAlive++;
    return {
      residue, byType, emberAlive, flashAlive, farCells,
      boltsActive, boltSegs,
      // Mean carry coefficient over live residue cells — >0 proves the
      // far-side (non-magenta) brightness lift is actually reaching marks.
      carryAvg: carryN ? +(carrySum / carryN).toFixed(3) : 0,
      // Split counts: carryNear = magenta/gate side (lift ~0), carryFar =
      // the side away from the torii (lift >= ~0.55x kind gain applied).
      carryNear, carryFar,
      landings: stats.landings, flashes: stats.flashes,
      deposits: stats.deposits, ignitions: stats.ignitions, bolts: stats.bolts,
      // Effective wind (tuner windSpeed override included) — probe-only.
      wind: windNow(),
      // Multi-layer rig snapshot (worm#60): live instance counts per layer.
      layers: {
        precip: precip.count,
        blizzard: blizzard.count,
        sheets: sheetActive,
        sheetCells: sheets.count,
        bursts: burstsAlive,
        sparks: sparks.count,
        bits: bits.count,
      },
    };
  }

  // NaN/Infinity audit over every particle array (debug/probe-only; O(n)
  // scan, never called from the frame loop). Catches corrupted pool state
  // in headless verification runs.
  function validate() {
    const bad = [];
    const check = (arr, name) => {
      for (let i = 0; i < arr.length; i++) {
        if (!Number.isFinite(arr[i])) { bad.push(name + "[" + i + "]"); break; }
      }
    };
    check(pX, "pX"); check(pY, "pY"); check(pZ, "pZ"); check(pV, "pV"); check(pS, "pS"); check(pPh, "pPh");
    check(bX, "bX"); check(bY, "bY"); check(bZ, "bZ"); check(bV, "bV"); check(bS, "bS"); check(bLen, "bLen"); check(bPh, "bPh");
    check(shX, "shX"); check(shY, "shY"); check(shZ, "shZ"); check(shSpd, "shSpd"); check(shPh, "shPh");
    check(shCells, "shCells"); check(shCellS, "shCellS");
    check(buX, "buX"); check(buY, "buY"); check(buZ, "buZ"); check(buVX, "buVX"); check(buVY, "buVY"); check(buVZ, "buVZ");
    check(buLife, "buLife"); check(buMax, "buMax"); check(buSize, "buSize");
    check(buR, "buR"); check(buG, "buG"); check(buB, "buB");
    return {
      ok: bad.length === 0, bad,
      precip: precip.count, blizzard: blizzard.count,
      sheets: sheets.count, bursts: burstsAlive,
    };
  }

  return {
    update, onLand, onSettle, fireBolt, debug, validate,
    // Layer C emitters (renderer hooks: eat/death bursts, snow kick-up).
    sparkBurst, splashDrops, kickUp, debrisBurst,
    // Scalar layer getters (renderer getters delegate; no per-call allocation).
    precipCount: () => precip.count,
    blizzardCount: () => blizzard.count,
    sheetCount: () => sheetActive,
    duskMistCount: () => duskMist.count,
    layerCounts: () => ({ precip: precip.count, blizzard: blizzard.count, sheets: sheetActive, sheetCells: sheets.count, bursts: burstsAlive }),
    precipColorHex: () => matPrecip.color.getHexString(),
    mats: [matMatte, matGlow, matFlash, boltMat, matPrecip, matBlizzard, matSheet, matDuskMist, matSpark, matBit, matSpec, matMeteorRock, matMeteorHolo, matMeteorRing, matNaturalRock, matMeteorAura, matMeteorWake, matCraterRim, matCraterPool, matOceanWave, matPetal, matHoloPetal],
  };
}
