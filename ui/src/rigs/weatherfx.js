// Weather particle physics: landing ground-glow flashes + ground residue.
// Landings light up the surface like the worm's platform-hit floor ripple:
// a quick additive glow patch at the impact point that expands and fades —
// no flying droplets. Pooled and capped: one residue decal per ground cell
// (thin voxel layers on ground/rock top faces) decaying over ~30-60s so the
// city recovers. Driven by WEATHER_REGISTRY fields: residue
// ("wet"|"snow"|"lava"|"ash"|"petals"|"scorch"|"ember"), splash (boolean),
// meteor/ember settle hooks. No per-frame allocations in the hot path: all
// state lives in preallocated typed arrays / object pools.
import { COLS, ROWS, THEME_PALETTES, WEATHER_REGISTRY } from "../data.js";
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
  const { box, dummy, scene, game, tmpColor, cx, cz, cam, tune, trail } = ctx;

  // Precomputed per-cell CARRY coefficient: the arena's neon district (CYBER
  // torii + magenta signage) sits to the NORTH, so the wet treatment historically
  // read strongest there and faded on the far side (Dusk: "emphasize the
  // non-magenta parts"). Cells get a 0..1 lift based on world z — 0 at/behind
  // board center, smoothstep-ramped to 1 at the south edge — so residue on the
  // side away from the gate stays readable. Theme-agnostic by construction.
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
  // a ground impact point, with short branches. Fired in sync with the
  // renderer's global flash spike so the whole scene lights up as the bolt
  // strikes. Additive, fog-immune (reads through storm murk), theme-aware
  // tint resolved at strike time (weather rainColor, else theme head accent).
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
  // Layer A — dense precipitation: one pooled typed-array field (streaks,
  //   flakes, rising motes, meteor chunks) with per-weather counts, three
  //   depth-parallax bands (near: big + fast, far: small + slow) and
  //   velocity-aligned stretch on the streaks.
  // Layer B — drifting atmospheric sheets/squalls: each sheet is a blob of
  //   grid-snapped voxel cells (pixelated translucent slab) sweeping with
  //   the wind; positions and pulses are quantized so the motion reads as
  //   stepped voxels, never a smooth smudge.
  // Layer C — burst/event voxels: additive spark cubes (bloom food), splash
  //   droplets, snow kick-up and chunky death debris — pooled, gravity +
  //   floor bounce, per-instance color.
  // Allocation-free per frame: every pool is preallocated typed arrays and
  //   the shared dummy writes instance matrices.
  const PRECIP_MAX = 600;     // pool capacity (RAIN_MAX parity)
  const PRECIP_BASE = 200;    // arena drop budget at rain=1.0
  const PRECIP_SAND_MUL = 3;  // sandbox spreads precipitation over ~3.4x area
  const BLIZZARD_MAX = 900;   // dedicated SNOWSTORM volume (front flakes + streaks)
  const BLIZZARD_FRONT = 220; // first N instances = soft foreground flakes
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

  // Background horizon meteor rock + orbiting debris + slow falling rock meteors
  // (fog:false so the distant horizon rock reads huge & crisp like hurricane.js).
  const METEOR_ROCK_MAX = 40;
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
  // TORN_POS = { x: -52, z: -70 }): fixed independent of the worm, constant
  // rock ball silhouette (never changes shape/shrinks/pops), with holographic
  // scan rings & steady orbiting rock debris.
  const METEOR_POS = { x: -48, y: 19.5, z: -62 };
  const METEOR_R = 15.5;
  let meteorAnchored = false, meteorAnchorX = 0, meteorAnchorZ = 0, meteorSandboxSnap = false;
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
  // 52 fast diagonal blazing fireball streaks raining across the city
  const FAST_METEOR_N = 52;
  const fmX = new Float32Array(FAST_METEOR_N), fmY = new Float32Array(FAST_METEOR_N),
        fmZ = new Float32Array(FAST_METEOR_N), fmSpd = new Float32Array(FAST_METEOR_N),
        fmSz = new Float32Array(FAST_METEOR_N);
  for (let i = 0; i < FAST_METEOR_N; i++) {
    fmX[i] = (Math.random() - 0.5) * 48;
    fmY[i] = 1.2 + Math.random() * 13.5;
    fmZ[i] = (Math.random() - 0.5) * 48;
    fmSpd[i] = 10.5 + Math.random() * 6.5;
    fmSz[i] = 0.16 + Math.random() * 0.13;
  }

  const SPEC_COL_A = new THREE.Color(), SPEC_COL_B = new THREE.Color(), SPEC_COL_C = new THREE.Color();
  const PETAL_PAL = [0xf9a8d4, 0xf472b6, 0xfce7f3, 0xec4899, 0xfbcfe8, 0xffffff];
  const EMBER_PAL = [0xff4500, 0xfb923c, 0xfacc15, 0xfef08a];
  const FIREFLY_PAL = [0xfde047, 0xbef264, 0xfef08a, 0xfacc15];
  const CYBER_FIREFLY_PAL = [0x22d3ee, 0xec4899, 0x67e8f9, 0xf472b6, 0x22d3ee, 0xec4899, 0xfde047, 0xfacc15];
  const BASALT_PAL = [0x3d353c, 0x4b4046, 0x2f282f, 0x54444a];
  const AURORA_RIBBONS = [
    { radius: 34, yBase: 1.6, hBase: 5.5, hAmp: 5.5, cols: 34, arc: 1.9, gain: 0.72 },
    { radius: 78, yBase: 11.5, hBase: 10.0, hAmp: 12.0, cols: 38, arc: 2.3, gain: 0.58 },
    { radius: 94, yBase: 16.5, hBase: 12.0, hAmp: 13.0, cols: 38, arc: 2.4, gain: 0.50 },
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
    bX[i] = (Math.random() - 0.5) * (COLS + 24);
    bY[i] = Math.random() * 14;
    bZ[i] = (Math.random() - 0.5) * (ROWS + 20);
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
  let curW = null, cfgSandbox = null, cfgMul = -1;
  let precipCount = 0, precipSpeed = 6;
  let sheetActive = 0, sheetEnv = 0;

  function windNow() {
    const w = curW || WEATHER_REGISTRY.CLEAR;
    return tune && tune.windSpeed != null ? tune.windSpeed : (w.wind || 0);
  }

  function configurePrecip(w, mul) {
    precipCount = Math.min(PRECIP_MAX, Math.round((w.rain || 0) * PRECIP_BASE * (game.sandbox ? PRECIP_SAND_MUL : 1) * mul));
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
    if (weatherId === "PETALS") n = 12;
    else if (weatherId === "EMBERFALL") n = 10;
    else if (weatherId === "METEORS") n = 8;
    else if (w.blizzard || w.gust) n = 12;
    else if (weatherId === "HURRICANE") n = 14;
    else if (weatherId === "STORM") n = 7;
    sheetActive = n;
    matSheet.color.set(
      weatherId === "PETALS" ? "#fbcfe8"
      : weatherId === "EMBERFALL" ? "#ff6a2a"
      : weatherId === "METEORS" ? "#ff5a1f"
      : (w.blizzard || w.gust ? "#d9e8f8" : (w.rainColor || "#b8c8da")));
    matSheet.opacity = weatherId === "PETALS" ? 0.095 : weatherId === "EMBERFALL" ? 0.085 : 0.075;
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
    const t = TYPE_BY_NAME[w.residue] || 0;
    flashCol.set(FLASH_HEX[t] || (w.meteor ? "#ff7a2f" : w.rainColor || "#bcd7ff"));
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
  // floor. Matches the renderer's block draw (h = 0.9 + v*0.45, top = h-0.02)
  // and the World Scribe structures (worm#66): obelisks/ruins report their
  // own heights so weather lands on the surface actually drawn.
  // District-aware (worm#61): with an Obstacles preset the solid cells are
  // multi-height towers — weather lands on the tower roof actually drawn.
  // Architecture-aware (worm#83): an active spec owns the skyline — structure
  // cells surface at their generated tower top, and the remaining solid cells
  // are small filler blocks (the district-tower read only applies to spec-less
  // district worlds).
  function sandboxSurface(gx, gz) {
    const c = cellAt(game.seed, gx, gz, game.chron, game.env.obstacles, game.arch);
    if (!c.solid) return 0;
    // Per-world architecture (worm#83): structure cells surface at the tower
    // top — embers/flashes ride the generated skyline, not the base block.
    if (c.struct) return c.struct.height;
    const ov = game.chron ? overlayOf(game.chron, gx, gz, SAFE_RADIUS) : null;
    if (ov && ov.code === OV.OBELISK) return 2.1 + ov.h * 1.7 - 0.02;
    if (ov && ov.code === OV.RUIN) return 0.45 + ov.h * 0.8 - 0.02;
    if (districtActive(game.env.obstacles) && !hasArchitecture(game.arch)) return towerAt(game.seed, gx, gz).h - 0.02;
    return 0.88 + c.variant * 0.45;
  }

  // True when cell (gx, gz) lies inside the streamed terrain window around
  // the CAMERA focus — outside it there is no rendered surface to light up.
  // (Issue #57: the window streams around the camera, not the head; in
  // follow mode the focus trails the head, so play is unchanged.)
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

  // ---- Public hooks (called from the renderer's rain updater) -----------

  // A falling particle hit a surface at world (wx, wz).
  function onLand(wx, wz, w) {
    stats.landings++;
    if (w !== lastW) rebuildColors(w);
    const gx = Math.round(wx + cx), gz = Math.round(wz + cz);
    if (game.sandbox) {
      // Sandbox: the surface is the streamed terrain, not the arena board.
      // Arena residue decals are grid-indexed and stay off here; weather
      // residue rides the reactive trail field instead (issue #62) as
      // world-coordinate tile tints. Outside the window there is no rendered
      // ground: skip the glows.
      if (!inSandWindow(gx, gz)) return;
      const surfY = sandboxSurface(gx, gz);
      if (w.splash && !w.flash && flashBudget > 0 && Math.random() < 0.55) {
        flashBudget--;
        spawnFlash(wx, surfY + 0.05, wz);
      }
      if (w.meteor && Math.random() < 0.7) spawnEmber(wx, surfY + 0.08, wz, 1.6 + Math.random() * 1.2, 1);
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
    // Storm/hurricane skip the per-drop flash: there the voxel bolt (and its
    // impact glow) owns the light show — random white drops read as failed
    // lightning (Dusk review of PR #44).
    if (w.splash && !w.flash && flashBudget > 0 && Math.random() < 0.55) {
      flashBudget--;
      spawnFlash(wx, surfY + 0.05, wz);
    }
    // Meteor impacts also leave a brief ember glow on the scorch.
    if (w.meteor && Math.random() < 0.7) spawnEmber(wx, surfY + 0.08, wz, 1.6 + Math.random() * 1.2, 1);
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
  // flash spike, so bolt + scene-wide light-up are synced). The impact point
  // is a random board cell in the arena — or a point near the head in
  // sandbox — the bolt hits the world, not the worm — and fires a strong
  // ground glow flash AT the impact, tying the landing light to the bolt.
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
  // configure time), velocity-aligned streak stretch, Layer C splash-droplet
  // hooks on wet landings. Volume centered on the camera target (follows the
  // head near the board / free-roam pans), sized past the board edges.
  function updatePrecip(dt, ts) {
    if (!precipCount) return;
    const w = curW || WEATHER_REGISTRY.CLEAR;
    const snow = !!w.snow, rise = !!w.rise, meteor = !!w.meteor;
    const wind = windNow();
    const rcx = cam.target.x, rcz = cam.target.z;
    const halfX = game.sandbox ? SAND_HALF : COLS / 2 + 9;
    const halfZ = game.sandbox ? SAND_HALF : ROWS / 2 + 7;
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
          pY[i] = 8.5 + Math.random() * 4.5;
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
    const halfX = game.sandbox ? SAND_HALF : COLS / 2 + 9;
    const halfZ = game.sandbox ? SAND_HALF : ROWS / 2 + 7;
    const g0 = Math.sin(ts * 0.0007) * 0.5 + Math.sin(ts * 0.0023) * 0.5;
    const drive = wind * (0.62 + 0.38 * g0) + (w.gust || 0) * g0 * 1.4;
    blizzard.count = BLIZZARD_MAX;
    for (let i = 0; i < BLIZZARD_MAX; i++) {
      const front = bFront[i] === 1;
      const fall = bV[i] * precipSpeed;
      bY[i] -= fall * dt;
      const shear = front ? 0.5 : 1.25;
      bX[i] += (drive * shear + Math.sin(ts * 0.0016 + bPh[i]) * 0.5) * dt;
      bZ[i] += (Math.cos(ts * 0.0011 + bPh[i] * 1.7) * 0.35 + drive * 0.22) * dt;
      if (bY[i] < 0.06) {
        onLand(bX[i], bZ[i], w);
        bY[i] = 8.5 + Math.random() * 5.5;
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
  // voxel cells; positions, bob and pulse are quantized so the sweep reads
  // as stepped voxels (pixelated translucent planes), wind-driven and
  // wrapping the camera volume. Envelope eases in/out; the fade is itself
  // stepped (voxel pop-in, never a smooth dissolve).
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
    const isCyber = game.env.theme === "CYBER";
    const t = ts * 0.001;
    const rcx = cam.target.x, rcz = cam.target.z;
    const halfX = game.sandbox ? SAND_HALF * 0.85 : COLS / 2 + 12;
    const halfZ = game.sandbox ? SAND_HALF * 0.85 : ROWS / 2 + 10;
    let si = 0, pi = 0, hpi = 0, mri = 0, mhi = 0, mgi = 0;
    if (wid !== "METEORS" || meteorSandboxSnap !== !!game.sandbox) {
      meteorAnchored = false;
      meteorSandboxSnap = !!game.sandbox;
    }

    if (wid === "AURORA") {
      // Sky-anchored aurora backdrop (never sliding with the worm: fixed at
      // world origin in Arena, sky-dome around cam.target in Sandbox with pure
      // sky-angle waves). Two tiers: a mid-horizon luminous shimmer-veil that
      // glows behind the northern skyline even at default isometric camera,
      // plus high sky curtains when orbiting/tilting.
      const skyX = game.sandbox ? rcx : 0;
      const skyZ = game.sandbox ? rcz : 0;
      const sceneBreath = 0.5 + 0.5 * Math.sin(t * 0.65);
      // Northwest sky center (-0.616, -0.788) = angle ~ -0.66 rad from -Z
      const nwCenter = -0.66;
      for (let r = 0; r < AURORA_RIBBONS.length; r++) {
        const rb = AURORA_RIBBONS[r];
        for (let c = 0; c < rb.cols && si < SPEC_MAX - 2; c++) {
          const u = c / (rb.cols - 1);
          const ang = nwCenter + (u - 0.5) * rb.arc;
          const wave = Math.sin(ang * 5.0 + t * (0.38 + r * 0.08) + r * 2.1) * (r === 0 ? 1.8 : 4.0)
                     + Math.cos(ang * 9.5 - t * 0.52 + r) * (r === 0 ? 0.7 : 1.5);
          const rr = rb.radius + wave;
          const wx = skyX + Math.sin(ang) * rr;
          const wz = skyZ - Math.cos(ang) * rr;
          const breath = 0.5 + 0.5 * Math.sin(ang * 6.0 - t * 0.85 + r * 1.7);
          const colH = rb.hBase + breath * rb.hAmp;
          const edgeFade = Math.sin(u * Math.PI);
          const bright = (0.30 + 0.55 * breath) * edgeFade * rb.gain;
          if (bright < 0.04) continue;
          if (isCyber) {
            SPEC_COL_A.set(0x22d3ee);
            SPEC_COL_B.set(0xec4899);
            const split = 0.5 + 0.5 * Math.sin(ang * 2.1 + t * 0.45 + r * 1.3);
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
          dummy.scale.set(segW, colH, r === 0 ? 0.35 : 0.55);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.copy(tmpColor).multiplyScalar(bright * 0.46);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;

          // Glowing lower ionization rim
          dummy.position.set(wx, rb.yBase + 0.55, wz);
          dummy.scale.set(segW * 1.05, r === 0 ? 0.85 : 1.2, 0.55);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.copy(tmpColor).lerp(cWhite, 0.25).multiplyScalar(bright * 0.88);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
        }
      }
      // CYBER subtle sci-fi tells: world-space ionized ground shimmers +
      // faint perimeter atmospheric sky-projector haze shafts.
      if (isCyber) {
        // 12 faint distant perimeter sky-projector beams rising toward the clouds
        for (let b = 0; b < 12 && si < SPEC_MAX; b++) {
          const ba = (b / 12) * Math.PI * 2 + 0.25;
          const br = 26 + (b % 3) * 3.5;
          const bx = skyX + Math.cos(ba) * br;
          const bz = skyZ + Math.sin(ba) * br;
          const bp = 0.5 + 0.5 * Math.sin(t * 0.75 + b * 1.3);
          dummy.position.set(bx, 7.0, bz);
          dummy.rotation.set(0, ba, 0);
          dummy.scale.set(0.28, 14.0, 0.28);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_A.set(0x22d3ee); SPEC_COL_B.set(0xec4899);
          SPEC_COL_C.copy(SPEC_COL_A).lerp(SPEC_COL_B, (b & 1) ? 1 - sceneBreath : sceneBreath).multiplyScalar(0.14 + 0.16 * bp);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
        }
        // World-space ionized pavement motes & pulse pads (100% worm-independent)
        const ionN = 112;
        const loX = rcx - halfX, loZ = rcz - halfZ;
        const spanX = halfX * 2, spanZ = halfZ * 2;
        for (let i = 0; i < ionN && si < SPEC_MAX; i++) {
          const ph = ffPh[i];
          const cyc = (t * (0.28 + (i % 5) * 0.05) + ph) % 1;
          const env = Math.sin(cyc * Math.PI);
          if (env < 0.05) continue;
          const ix = loX + (((ffX[i] - loX) % spanX) + spanX) % spanX;
          const iz = loZ + (((ffZ[i] - loZ) % spanZ) + spanZ) % spanZ;
          const iy = 0.08 + cyc * 1.35;
          const isPad = (i % 4 === 0);
          dummy.position.set(ix, iy, iz);
          dummy.rotation.set(0, isPad ? Math.PI / 4 : 0, 0);
          if (isPad) {
            const ps = 0.28 + cyc * 0.52;
            dummy.scale.set(ps, 0.025, ps);
          } else {
            const ms = 0.065 * (0.5 + 0.65 * env);
            dummy.scale.set(ms, ms * 2.5, ms);
          }
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_A.set(0x22d3ee); SPEC_COL_B.set(0xec4899);
          const sideMix = 0.5 + 0.5 * Math.sin(ix * 0.08 + t * 0.45);
          SPEC_COL_C.copy(SPEC_COL_A).lerp(SPEC_COL_B, sideMix * 0.6 + sceneBreath * 0.4)
            .multiplyScalar(env * (isPad ? 0.44 : 0.82));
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
      for (let i = 0; i < PETAL_MAX; i++) {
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
          SPEC_COL_C.set(PETAL_PAL[i % PETAL_PAL.length]);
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
      // ground squares). In CYBER, cyan & magenta lead with warm yellow/gold
      // as a supporting accent so the swarm harmonizes with the city; non-CYBER
      // themes keep classic golden/lime fireflies.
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
        const colHex = isCyber
          ? CYBER_FIREFLY_PAL[i % CYBER_FIREFLY_PAL.length]
          : FIREFLY_PAL[i % FIREFLY_PAL.length];

        // Bright floating firefly core
        const coreS = 0.135 * (0.7 + 0.7 * pulse);
        dummy.position.set(wx, wy, wz);
        dummy.rotation.set(0, isDrone ? t * 3 + i : 0, 0);
        dummy.scale.set(coreS, coreS, coreS);
        dummy.updateMatrix();
        specMesh.setMatrixAt(si, dummy.matrix);
        SPEC_COL_C.set(colHex).lerp(cWhite, pulse * 0.45).multiplyScalar(0.65 + pulse * 1.35);
        specMesh.setColorAt(si, SPEC_COL_C);
        si++;

        // Soft additive glow halo
        if (pulse > 0.18 && si < SPEC_MAX) {
          const haloS = coreS * (3.0 + pulse * 2.2);
          dummy.scale.set(haloS, haloS, haloS);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.set(colHex).multiplyScalar(pulse * 0.38);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
        }
      }
    } else if (wid === "METEORS") {
      // Hurricane-style independent background horizon landmark: a colossal
      // sculpted craggy rock ball (constant shape, never morphs or tracks the
      // worm) lit with holographic wireframe projection & orbital scan rings,
      // plus slow background falling rock meteors and fast diagonal streaks.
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
      if (matMeteorRock.emissive) matMeteorRock.emissive.set(isCyber ? 0x3b120e : 0x5c180a);
      matMeteorRock.emissiveIntensity = 0.34;
      dummy.position.set(bx0, by0, bz0);
      dummy.rotation.set(spinX, spinY, 0.15);
      dummy.scale.set(METEOR_R, METEOR_R * 0.96, METEOR_R);
      dummy.updateMatrix();
      meteorRockMesh.setMatrixAt(mri, dummy.matrix);
      SPEC_COL_C.set(0x453b42);
      meteorRockMesh.setColorAt(mri, SPEC_COL_C);
      mri++;

      // 2. Holographic wireframe lighting shell hugging the rock's rocky facets
      const holoPulse = 0.5 + 0.5 * Math.sin(t * 0.9);
      dummy.position.set(bx0, by0, bz0);
      dummy.rotation.set(spinX, spinY, 0.15);
      dummy.scale.set(METEOR_R * 1.032, METEOR_R * 0.992, METEOR_R * 1.032);
      dummy.updateMatrix();
      meteorHoloMesh.setMatrixAt(mhi, dummy.matrix);
      if (isCyber) {
        SPEC_COL_A.set(0x22d3ee); SPEC_COL_B.set(0xec4899);
        SPEC_COL_C.copy(SPEC_COL_A).lerp(SPEC_COL_B, holoPulse * 0.55);
      } else {
        SPEC_COL_C.set(0xff6a2a);
      }
      meteorHoloMesh.setColorAt(mhi, SPEC_COL_C);
      mhi++;

      // Subtle outer atmospheric heat-glow wireframe aura
      dummy.position.set(bx0, by0 - 0.6, bz0);
      dummy.rotation.set(spinX * 0.7, -spinY * 0.5, 0.3);
      dummy.scale.set(METEOR_R * 1.11, METEOR_R * 1.06, METEOR_R * 1.11);
      dummy.updateMatrix();
      meteorHoloMesh.setMatrixAt(mhi, dummy.matrix);
      SPEC_COL_C.set(isCyber ? 0xff5a1f : 0xfb923c).multiplyScalar(0.55 + 0.2 * holoPulse);
      meteorHoloMesh.setColorAt(mhi, SPEC_COL_C);
      mhi++;

      // 3. Crisp counter-rotating holographic scan/containment rings (hurricane style)
      for (let r = 0; r < 4; r++) {
        const rr = METEOR_R * (r === 3 ? 1.09 : 1.22 + r * 0.13);
        const dir = (r & 1) ? -1 : 1;
        dummy.position.set(bx0, by0 + (r === 3 ? -METEOR_R * 0.22 : 0), bz0);
        dummy.rotation.set(
          r === 3 ? Math.PI * 0.5 + 0.18 : (0.95 + r * 0.36),
          t * (0.14 + r * 0.04) * dir + r * 1.1,
          r * 0.48);
        dummy.scale.set(rr, rr, rr);
        dummy.updateMatrix();
        meteorRingMesh.setMatrixAt(mgi, dummy.matrix);
        if (r === 3) SPEC_COL_C.set(0xff5a1f).multiplyScalar(0.85);
        else if (isCyber) SPEC_COL_C.set(r === 0 ? 0x22d3ee : r === 1 ? 0xec4899 : 0x67e8f9);
        else SPEC_COL_C.set(r === 1 ? 0xfde047 : 0xff7a2f);
        meteorRingMesh.setColorAt(mgi, SPEC_COL_C);
        mgi++;
      }

      // 4. 20 Steady orbiting rock debris chunks around the giant rock ball
      for (let i = 0; i < ORBIT_DEB_N && mri < METEOR_ROCK_MAX; i++) {
        const a = odAng[i] + t * odW[i];
        dummy.position.set(
          bx0 + Math.cos(a) * odRad[i],
          by0 + odY[i] + Math.sin(t * 0.6 + i) * 0.6,
          bz0 + Math.sin(a) * odRad[i]);
        dummy.rotation.set(t * 0.5 + i, t * 0.7 + i * 2, i);
        const ds = odSz[i];
        dummy.scale.set(ds, ds * 0.85, ds * 1.08);
        dummy.updateMatrix();
        meteorRockMesh.setMatrixAt(mri, dummy.matrix);
        SPEC_COL_C.set(BASALT_PAL[i % BASALT_PAL.length]);
        meteorRockMesh.setColorAt(mri, SPEC_COL_C);
        mri++;
      }

      // 5. 6 Slowly falling background flaming rock meteors along the distant sky
      //    (anchored to meteorAnchorX/Z, completely independent of the worm)
      const nwAngle = -0.66;
      for (let i = 0; i < BG_METEOR_N && mri < METEOR_ROCK_MAX && si < SPEC_MAX - 4; i++) {
        const cyc = (t * (0.038 + (i % 3) * 0.01) + bgmPh[i]) % 1;
        const env = cyc < 0.08 ? cyc / 0.08 : (cyc > 0.86 ? Math.max(0, 1 - (cyc - 0.86) / 0.14) : 1);
        const a = nwAngle + bgmAng[i];
        const dd = bgmDist[i];
        const bx = meteorAnchorX + Math.sin(a) * dd + cyc * 9.5;
        const bz = meteorAnchorZ - Math.cos(a) * dd + cyc * 6.5;
        const by = 32.0 - cyc * 28.0;
        const bs = bgmSize[i] * env;
        dummy.position.set(bx, by, bz);
        dummy.rotation.set(t * 0.6 + i, t * 0.9 + i * 2, i);
        dummy.scale.set(bs, bs * 0.9, bs * 1.06);
        dummy.updateMatrix();
        meteorRockMesh.setMatrixAt(mri, dummy.matrix);
        SPEC_COL_C.set(BASALT_PAL[i % BASALT_PAL.length]);
        meteorRockMesh.setColorAt(mri, SPEC_COL_C);
        mri++;
        for (let seg = 0; seg < 3 && si < SPEC_MAX; seg++) {
          const tsOff = seg * bs * 1.15;
          dummy.position.set(bx - tsOff * 0.42, by + tsOff * 0.92, bz - tsOff * 0.3);
          dummy.rotation.set(0, 0, -0.4);
          const sc = bs * (1.18 - seg * 0.24);
          dummy.scale.set(sc * 0.62, sc * (seg === 0 ? 1.0 : 1.85), sc * 0.62);
          dummy.updateMatrix();
          specMesh.setMatrixAt(si, dummy.matrix);
          SPEC_COL_C.set(seg === 0 ? 0xfde047 : seg === 1 ? 0xff6a2a : 0xdc2626)
            .multiplyScalar((0.82 - seg * 0.22) * env);
          specMesh.setColorAt(si, SPEC_COL_C);
          si++;
        }
      }

      // 6. 52 Fast blazing diagonal meteor streaks raining around the city
      const loX = rcx - halfX, loZ = rcz - halfZ;
      const spanX = halfX * 2, spanZ = halfZ * 2;
      for (let i = 0; i < FAST_METEOR_N && si < SPEC_MAX - 2; i++) {
        const sp = fmSpd[i];
        fmX[i] += sp * 0.56 * dt;
        fmY[i] -= sp * 0.86 * dt;
        fmZ[i] += sp * 0.26 * dt;
        if (fmY[i] < 0.1) {
          onLand(fmX[i], fmZ[i], curW || WEATHER_REGISTRY.METEORS);
          if (Math.random() < 0.55) sparkBurst(fmX[i], 0.25, fmZ[i], "#ff7a2f", 5, 1.25);
          fmY[i] = 9.5 + Math.random() * 5.0;
          fmX[i] = rcx + (Math.random() - 0.5) * 2 * halfX - 4;
          fmZ[i] = rcz + (Math.random() - 0.5) * 2 * halfZ - 2;
        }
        if (fmX[i] > rcx + halfX) fmX[i] -= spanX; else if (fmX[i] < loX) fmX[i] += spanX;
        if (fmZ[i] > rcz + halfZ) fmZ[i] -= spanZ; else if (fmZ[i] < loZ) fmZ[i] += spanZ;

        const sz = fmSz[i];
        const leanZ = Math.atan2(-0.56, -0.86);
        dummy.position.set(fmX[i], fmY[i], fmZ[i]);
        dummy.rotation.set(0, 0, leanZ);
        dummy.scale.set(sz * 1.25, sz * 2.5, sz * 1.25);
        dummy.updateMatrix();
        specMesh.setMatrixAt(si, dummy.matrix);
        SPEC_COL_C.set(0xfef08a).lerp(cWhite, 0.55);
        specMesh.setColorAt(si, SPEC_COL_C);
        si++;
        dummy.position.set(fmX[i] - 0.56 * 1.35, fmY[i] + 0.86 * 1.35, fmZ[i] - 0.26 * 1.35);
        dummy.scale.set(sz * 0.72, 2.3 + sz * 6.0, sz * 0.72);
        dummy.updateMatrix();
        specMesh.setMatrixAt(si, dummy.matrix);
        SPEC_COL_C.set(i % 2 ? 0xff5a1f : 0xfb923c).multiplyScalar(0.92);
        specMesh.setColorAt(si, SPEC_COL_C);
        si++;
      }
    }

    specMesh.count = si;
    petalMesh.count = pi;
    holoPetalMesh.count = hpi;
    meteorRockMesh.count = mri;
    meteorHoloMesh.count = mhi;
    meteorRingMesh.count = mgi;
    if (si) { specMesh.instanceMatrix.needsUpdate = true; if (specMesh.instanceColor) specMesh.instanceColor.needsUpdate = true; }
    if (pi) { petalMesh.instanceMatrix.needsUpdate = true; if (petalMesh.instanceColor) petalMesh.instanceColor.needsUpdate = true; }
    if (hpi) { holoPetalMesh.instanceMatrix.needsUpdate = true; if (holoPetalMesh.instanceColor) holoPetalMesh.instanceColor.needsUpdate = true; }
    if (mri) { meteorRockMesh.instanceMatrix.needsUpdate = true; if (meteorRockMesh.instanceColor) meteorRockMesh.instanceColor.needsUpdate = true; }
    if (mhi) { meteorHoloMesh.instanceMatrix.needsUpdate = true; if (meteorHoloMesh.instanceColor) meteorHoloMesh.instanceColor.needsUpdate = true; }
    if (mgi) { meteorRingMesh.instanceMatrix.needsUpdate = true; if (meteorRingMesh.instanceColor) meteorRingMesh.instanceColor.needsUpdate = true; }
  }

  // ---- Per-frame update --------------------------------------------------
  function update(dt, ts) {
    flashBudget = 5;
    dropBudget = 4;   // Layer C splash-droplet budget per frame

    // Weather/tuner config diff: re-derive pool counts, styles and sheet
    // activity only when the weather entry, sandbox flag or tuner particle
    // multiplier changes — never per frame.
    const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
    const mul = tune && tune.particleMul != null ? tune.particleMul : 1;
    if (w !== curW || game.sandbox !== cfgSandbox || mul !== cfgMul) {
      curW = w; cfgSandbox = game.sandbox; cfgMul = mul;
      rebuildColors(w);
      configurePrecip(w, mul);
      configureSheets(game.env.weather, w);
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
    layerCounts: () => ({ precip: precip.count, blizzard: blizzard.count, sheets: sheetActive, sheetCells: sheets.count, bursts: burstsAlive }),
    precipColorHex: () => matPrecip.color.getHexString(),
    mats: [matMatte, matGlow, matFlash, boltMat, matPrecip, matBlizzard, matSheet, matSpark, matBit, matSpec, matMeteorRock, matMeteorHolo, matMeteorRing, matPetal, matHoloPetal],
  };
}
