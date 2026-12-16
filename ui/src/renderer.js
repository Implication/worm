// Voxel 3D diorama renderer: three.js scene, ground, worm, face, weather.
// Theme decor + rigs are modules (src/decor, src/rigs); this file is engine.
import { COLS, ROWS, DIRS, THEME_PALETTES, THEME_ATMOSPHERE, THEME_REGISTRY, WEATHER_REGISTRY, FRUIT_SHAPES, MOODS, DREAM_MOODS, DREAM_MOOD_INTENSITY, sandboxSkin, effectiveWeather, wormStyleOf, defaultCutawayOf, meteorStyle } from './data.js';
import { createChunkStream, hashCell, cellAt, CHUNK, phasingSegments, cellBlocked, groundYAt, bandAt, bridgeAt, BAND, SAND_WIN, SAND_HALF, SAFE_RADIUS, createTrailField, districtActive, districtOf, avenueStep, structureAt, towerAt, monorailDeckAt, archStructureAt, DIST, ST, MONORAIL } from './sandbox.js';
import { hasArchitecture, cyberNeighborhood } from './architecture.js';
import { storageKey } from './preview-base.js';
import { overlayOf, OV } from './chronicle.js';
import { COAT_CODE } from './world-ledger.js';
import { game, resetGame, resizeCanvas } from './game.js';
import { sfx } from './audio.js';
import { showToast } from './toast.js';
import { buildThemeDecor } from './decor/index.js';
import { VOLCANO_SEASONS, DEFAULT_VOLCANO_SEASON, volcanoSeasonFromSearch } from './volcano-seasons.js';
import { createCyberRig } from './rigs/cyber.js';
import { createCyberWorksRig } from './rigs/cyber-works.js';
import { createCyberSiteRig } from './rigs/cyber-site.js';
import { createGardenSiteRig } from './rigs/garden-site.js';
import { createVolcanoHeadlandRig } from './rigs/volcano-headland.js';
import { createArcologyRig } from './rigs/arcology.js';
import { findArcologySite, isCyberArcologyArch, arcologyWorldBounds, ARC_FOOTPRINT } from './arcology.js';
import { findLandmarkSite, isCyberSiteArch, SITE_FOOTPRINT, SITE_HEIGHT } from './landmark-site.js';
import { findGardenSite, isGardenSiteArch, GARDEN_SITE_FOOTPRINT, GARDEN_SITE_HEIGHT } from './garden-site.js';
import { findVolcanoHeadland, isVolcanoHeadlandArch, VOLCANO_HEADLAND_FOOTPRINT, VOLCANO_HEADLAND_HEIGHT } from './volcano-headland.js';
import { createCityLife } from './rigs/citylife.js';
import { createFireworks } from './rigs/fireworks.js';
import { createChristmasFolk } from './rigs/christmas-folk.js';
import { createChristmasTrain } from './rigs/christmas-train.js';
import { createSkyClouds } from './rigs/skyclouds.js';
import { createHurricaneStorm } from './rigs/hurricane.js';
import { createWeatherFx } from './rigs/weatherfx.js';
import { createVoxelDebrisRig } from './rigs/voxel-debris.js';
import { createVolcanoRig } from './rigs/volcano.js';
import { createVolcanoKit, makeVolcanoAnchors } from './volcano-kit.js';
import { createGardenRig } from './rigs/garden.js';
import { createArcticRig } from './rigs/arctic.js';
import { arcticDayNow, resetArcticDay, setArcticDayPhase } from './arctic-day.js';
import { createGardenWorksRig } from './rigs/garden-works.js';
import { createPostFx } from './postfx.js';
import { createCameraOwner, CAMERA_OWNER, CAMERA_REASON } from './camera-owner.js';
import { createCameraShake, SHAKE } from './camera-shake.js';
import { createObserveSession, OBSERVE_EVENT } from './observe.js';
import { MOTION } from './shot-planner.js';
import { observeFrameOpts } from './observe-framing.js';
import { collectSignatureCandidates } from './signature-shots.js';
import { createSiteWatch, SITE_ARENA_CENTER, SITE_SANDBOX_Y_LIFT } from './site-watch.js';
import { createStoryFollow } from './story-follow.js';

    const VOXEL_CDN_SOURCES = [
      "https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js",
      "https://unpkg.com/three@0.169.0/build/three.module.js",
    ];
    const RENDERER_QUERY = (new URLSearchParams(location.search).get("renderer") || "").toLowerCase();
    let rendererMode = "2d";   // flips to "3d" once initVoxel3D() succeeds
    let voxel3D = null;

    // THEME_PALETTES / THEME_ATMOSPHERE are derived from THEME_REGISTRY (section
    // 1), so this renderer picks up new themes automatically.

    function setRendererBadge(text) {
      const badge = document.getElementById("renderer-badge");
      if (badge) badge.textContent = text;
    }

    async function loadThree() {
      let lastErr = null;
      for (const url of VOXEL_CDN_SOURCES) {
        try { return await import(url); } catch (e) { lastErr = e; }
      }
      throw lastErr || new Error("three.js unavailable");
    }

    function makeGlowTexture(THREE) {
      const c = document.createElement("canvas");
      c.width = c.height = 64;
      const g = c.getContext("2d");
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, "rgba(255,255,255,0.85)");
      grad.addColorStop(0.4, "rgba(255,255,255,0.3)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(c);
    }

    function createVoxelRenderer(THREE) {
      const canvas = document.getElementById("voxel-canvas");
      const wrap = document.getElementById("arena-wrap");
      const cx = (COLS - 1) / 2, cz = (ROWS - 1) / 2;   // grid -> world centering

      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(45, COLS / ROWS, 0.1, 220);
      scene.fog = new THREE.FogExp2(0x090d1a, 0.016);
      const clearColor = new THREE.Color();

      // Light rig: ambient + shadow-casting key + cool fill, swapped per theme.
      const ambient = new THREE.AmbientLight(0x26314f, 0.62);
      const sun = new THREE.DirectionalLight(0x9be7ff, 1.15);
      sun.position.set(11, 19, 8);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.left = -17; sun.shadow.camera.right = 17;
      sun.shadow.camera.top = 15; sun.shadow.camera.bottom = -15;
      sun.shadow.camera.near = 2; sun.shadow.camera.far = 55;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.02;
      const fillLight = new THREE.DirectionalLight(0xec4899, 0.3);
      fillLight.position.set(-9, 7, -10);
      // Wet-weather carry fill (Dusk review: "emphasize the non-magenta
      const wetFill = new THREE.DirectionalLight(0x9fc9e8, 0);
      wetFill.position.set(7, 9, 15);
      scene.add(ambient, sun, fillLight, wetFill, sun.target, wetFill.target);
      // EERIE emergency strobe: rare deep-crimson wash across the whole
      // board — the town's last emergency lighting shorting out. Intensity
      // 0 unless brokenCity weather is active; timing fully irregular.
      const strobeLight = new THREE.DirectionalLight(0x8a1220, 0);
      strobeLight.position.set(-7, 15, 10);
      scene.add(strobeLight, strobeLight.target);
      // AURORA dramatic split lighting: two opposing directional lights that
      // wash opposite faces of buildings & ground (CYBER: electric cyan vs
      // deep magenta; other themes: emerald vs violet). Zero intensity elsewhere.
      const auroraL = new THREE.DirectionalLight(0x22d3ee, 0);
      auroraL.position.set(-18, 14, -12);
      const auroraR = new THREE.DirectionalLight(0xec4899, 0);
      auroraR.position.set(18, 12, 14);
      scene.add(auroraL, auroraR, auroraL.target, auroraR.target);

      // One InstancedMesh per block class (one draw call each). Materials stay
      // white where per-instance colors carry the palette (ground/rocks/body/
      // dust/motes); uniform materials carry it elsewhere (walls/head/apples).
      const box = new THREE.BoxGeometry(1, 1, 1);
      const matGround = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.02 });
      const matWall   = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0.05 });
      const matRock   = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0.03 });
      const matBody   = new THREE.MeshStandardMaterial({ roughness: 0.5,  metalness: 0.08 });
      const matHead   = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1 });
      const matApple  = new THREE.MeshStandardMaterial({ roughness: 0.15, metalness: 0.05, emissiveIntensity: 0.55 });
      const matDust   = new THREE.MeshStandardMaterial({ roughness: 0.6,  metalness: 0.0 });
      const matMote   = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85 });

      const dummy = new THREE.Object3D();
      const tmpColor = new THREE.Color();
      const tmpVec = new THREE.Vector3();
      const WHITE = new THREE.Color("#ffffff");

      // Ground: static tile field (matrices once; colors re-shaded per frame).
      const GROUND_N = COLS * ROWS;
      const ground = new THREE.InstancedMesh(box, matGround, GROUND_N);
      ground.receiveShadow = true;
      ground.frustumCulled = false;
      for (let y = 0; y < ROWS; y++) {
        for (let x = 0; x < COLS; x++) {
          dummy.position.set(x - cx, -0.25, y - cz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0.96, 0.5, 0.96);
          dummy.updateMatrix();
          ground.setMatrixAt(y * COLS + x, dummy.matrix);
          ground.setColorAt(y * COLS + x, tmpColor.set("#161e38"));
        }
      }
      ground.instanceMatrix.needsUpdate = true;
      scene.add(ground);

      // Horizon: a vast dark plane under the tile field. FogExp2 swallows its
      // edges, so the diorama reads as an island in an open world, not a
      // boxed board.
      const matHorizon = new THREE.MeshStandardMaterial({ color: 0x0b1020, roughness: 1, metalness: 0 });
      const horizon = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), matHorizon);
      horizon.rotation.x = -Math.PI / 2;
      horizon.position.y = -0.52;
      horizon.receiveShadow = true;
      scene.add(horizon);

      // Boundary wall ring (SOLID walls only), half a cell outside the grid.
      const wallSlots = [];
      for (let i = 0; i < COLS; i++) {
        const wx = i - cx;
        wallSlots.push([wx, -ROWS / 2 - 0.5], [wx, ROWS / 2 + 0.5]);
      }
      for (let j = 0; j < ROWS; j++) {
        const wz = j - cz;
        wallSlots.push([-COLS / 2 - 0.5, wz], [COLS / 2 + 0.5, wz]);
      }
      wallSlots.push(
        [-COLS / 2 - 0.5, -ROWS / 2 - 0.5], [COLS / 2 + 0.5, -ROWS / 2 - 0.5],
        [-COLS / 2 - 0.5,  ROWS / 2 + 0.5], [COLS / 2 + 0.5,  ROWS / 2 + 0.5]);
      const walls = new THREE.InstancedMesh(box, matWall, wallSlots.length);
      walls.castShadow = true;
      walls.receiveShadow = true;
      walls.frustumCulled = false;
      wallSlots.forEach(([wx, wz], i) => {
        dummy.position.set(wx, 0.55, wz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.98, 1.1, 0.98);
        dummy.updateMatrix();
        walls.setMatrixAt(i, dummy.matrix);
      });
      walls.instanceMatrix.needsUpdate = true;
      scene.add(walls);

      const ROCK_MAX = 16;
      const rocks = new THREE.InstancedMesh(box, matRock, ROCK_MAX);
      rocks.castShadow = true;
      rocks.receiveShadow = true;
      rocks.frustumCulled = false;
      rocks.count = 0;
      scene.add(rocks);

      // ---- Sandbox: streaming chunked terrain (per-theme SANDBOX_SKINS) ----
      const SAND_N = SAND_WIN * SAND_WIN;   // SAND_WIN/SAND_HALF live in sandbox.js (shared with weatherfx)
      const SAND_TAPER = 7;                 // outer cells whose tiles/blocks dissolve into the horizon (issue #57)
      const SAND_BLOCK_MAX = 1536;          // worm#83: structure tiers push the block census past the legacy 6%-terrain budget
      const SAND_GLOW_MAX = 896;            // worm#83: structure beacons join pylons/studs in the glow pool
      // worm#61 district tower pools: bodies (opaque + holographic cutaway),
      // rooftop snow caps and facade window strips get dedicated meshes so
      // the cutaway pass can swap a whole tower kit between them per frame.
      const SAND_TOWER_MAX = 1024;
      const SAND_STRIP_MAX = 2048;
      const PLUME_MAX = 64;                 // pooled steam plumes over street vents
      const PLUME_RANGE = 13;               // vents within this radius of the focus steam
      const VENT_LIST_MAX = 512;
      const SAND_STRUCT_MAX = 512;          // generated spec structures per window (worm#83):
                                            // slot=4 caps a 72-cell window at (72/4)^2 = 324
      const SAND_WINDOW_MAX = 8192;         // lit window instances per window (worm#86): grid-facade
                                            // towers shed ~2-4k; the cap degrades gracefully (drops extras)
      const matSand = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness:0.05 });
      const matSandGlow = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      const matWindow = new THREE.MeshBasicMaterial({ fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      const matTowerCut = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.13, depthWrite: false, roughness: 0.25, metalness: 0.3 });
      const matCap = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0.02 });
      const matPlume = new THREE.MeshBasicMaterial({ color: 0x94a3b8, fog: false, transparent: true, opacity: 0.14, depthWrite: false });
      const sandGround = new THREE.InstancedMesh(box, matSand, SAND_N);
      sandGround.receiveShadow = true;
      sandGround.frustumCulled = false;
      sandGround.visible = false;
      const sandBlocks = new THREE.InstancedMesh(box, matSand, SAND_BLOCK_MAX);
      sandBlocks.castShadow = true;
      sandBlocks.receiveShadow = true;
      sandBlocks.frustumCulled = false;
      sandBlocks.visible = false;
      sandBlocks.count = 0;
      const sandGlow = new THREE.InstancedMesh(box, matSandGlow, SAND_GLOW_MAX);
      sandGlow.frustumCulled = false;
      sandGlow.visible = false;
      sandGlow.count = 0;
      const sandTowers = new THREE.InstancedMesh(box, matSand, SAND_TOWER_MAX);
      sandTowers.castShadow = true;
      sandTowers.receiveShadow = true;
      sandTowers.frustumCulled = false;
      sandTowers.visible = false;
      sandTowers.count = 0;
      const sandTowerCut = new THREE.InstancedMesh(box, matTowerCut, SAND_TOWER_MAX);
      sandTowerCut.frustumCulled = false;
      sandTowerCut.visible = false;
      sandTowerCut.count = 0;
      const sandCaps = new THREE.InstancedMesh(box, matCap, SAND_TOWER_MAX);
      sandCaps.receiveShadow = true;
      sandCaps.frustumCulled = false;
      sandCaps.visible = false;
      sandCaps.count = 0;
      const sandStrips = new THREE.InstancedMesh(box, matSandGlow, SAND_STRIP_MAX);
      sandStrips.frustumCulled = false;
      sandStrips.visible = false;
      sandStrips.count = 0;
      const sandWindows = new THREE.InstancedMesh(box, matWindow, SAND_WINDOW_MAX);
      sandWindows.frustumCulled = false;
      sandWindows.visible = false;
      sandWindows.count = 0;
      const sandPlumes = new THREE.InstancedMesh(box, matPlume, PLUME_MAX);
      sandPlumes.frustumCulled = false;
      sandPlumes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      sandPlumes.visible = false;
      sandPlumes.count = 0;
      // Street life (worm#86): parked cars + pedestrians on district avenue/
      const SAND_CAR_MAX = 640;
      const SAND_PERSON_MAX = 384;
      const SAND_CARLIGHT_MAX = 512;
      const SAND_LAMP_MAX = 512;
      const SAND_MARK_MAX = 640;
      const SAND_TRAFFIC_MAX = 320;
      const matStreetLife = new THREE.MeshBasicMaterial({ toneMapped: false });
      const sandCars = new THREE.InstancedMesh(box, matStreetLife, SAND_CAR_MAX);
      sandCars.frustumCulled = false;
      sandCars.visible = false;
      sandCars.count = 0;
      const sandPeople = new THREE.InstancedMesh(box, matStreetLife, SAND_PERSON_MAX);
      sandPeople.frustumCulled = false;
      sandPeople.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      sandPeople.visible = false;
      sandPeople.count = 0;
      const sandCarLights = new THREE.InstancedMesh(box, matStreetLife, SAND_CARLIGHT_MAX);
      sandCarLights.frustumCulled = false;
      sandCarLights.visible = false;
      sandCarLights.count = 0;
      const sandLamps = new THREE.InstancedMesh(box, matStreetLife, SAND_LAMP_MAX);
      sandLamps.frustumCulled = false;
      sandLamps.visible = false;
      sandLamps.count = 0;
      const sandMarks = new THREE.InstancedMesh(box, matStreetLife, SAND_MARK_MAX);
      sandMarks.frustumCulled = false;
      sandMarks.visible = false;
      sandMarks.count = 0;
      const sandTraffic = new THREE.InstancedMesh(box, matStreetLife, SAND_TRAFFIC_MAX);
      sandTraffic.frustumCulled = false;
      sandTraffic.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      sandTraffic.visible = false;
      sandTraffic.count = 0;
      const CAR_BODY = [0x394a6b, 0x5b3a68, 0x3a6b58, 0x6b3a3a, 0x494a5e, 0x2c3a4d];
      const CAR_GLASS = 0x9fd8ff;
      // Non-sandbox CYBER pedestrian jacket + skin palette (rigs/citylife.js parity).
      const PED_JACKET = [0x22d3ee, 0xec4899, 0xf59e0b, 0x6366f1, 0x4ade80, 0xe2e8f0, 0xf97316];
      const PED_SKIN = [0xc9b394, 0x8d6e56, 0xd9c6a8];
      const TRAFFIC_BODY = [0x5a76a8, 0x8a5a9e, 0x5aa886, 0xa85a5a, 0x6e7099, 0x4a8aa8];
      const LAMP_COL_CYBER = [0x22d3ee, 0x6fe3ff, 0xec4899, 0x22d3ee];
      const LAMP_COL_PURPLE = [0xa855f7, 0xc084fc, 0x22d3ee, 0xec4899];
      const LAMP_COL_YELLOW = [0xf59e0b, 0xfbbf24, 0x22d3ee, 0xffd9a0];
      const WIN_COL_CYBER = [0x22d3ee, 0xec4899, 0x9be7ff, 0x22d3ee, 0x6366f1];
      const WIN_COL_PURPLE = [0xa855f7, 0xc084fc, 0x818cf8, 0x22d3ee, 0xec4899];
      const WIN_COL_YELLOW = [0xf59e0b, 0xfbbf24, 0xfde047, 0x22d3ee];
      // Monorail trains (worm#86): multi-part voxel consists gliding in true
      // world space along the elevated deck lines. Overhead cables: static thin
      // spans strung between nearby tall towers (CYBER cityLife only).
      const SAND_TRAIN_MAX = 256;
      const SAND_CABLE_MAX = 192;
      const matTrain = new THREE.MeshBasicMaterial({ toneMapped: false });
      const sandTrains = new THREE.InstancedMesh(box, matTrain, SAND_TRAIN_MAX);
      sandTrains.frustumCulled = false;
      sandTrains.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      sandTrains.visible = false;
      sandTrains.count = 0;
      const matCable = new THREE.MeshBasicMaterial({ color: 0x46527e, toneMapped: false });
      const sandCables = new THREE.InstancedMesh(box, matCable, SAND_CABLE_MAX);
      sandCables.frustumCulled = false;
      sandCables.visible = false;
      sandCables.count = 0;
      const TRAIN_COL = 0xa8b4d8;
      // worm#55 Zen GARDEN pools: koi-pond water slabs (strata BAND.WATER
      const SAND_WATER_MAX = 1536;
      const SAND_GARDEN_MAX = 8192;
      const SAND_GARDEN_GLOW_MAX = 1024;
      const matWater = new THREE.MeshStandardMaterial({
        color: "#16324a", roughness: 0.18, metalness: 0.35,
        emissive: "#0a1e30", emissiveIntensity: 0.22,
      });
      // issue #301: InstancedMesh instance colours MULTIPLY the material colour,
      // so tinting the shared #16324a water "pale" still rendered near-black
      // (and a red tracer came out black, which is what gave it away). The
      // village's skating ponds need their own light ice material.
      const matIce = new THREE.MeshStandardMaterial({
        color: "#dcecf7", roughness: 0.12, metalness: 0.22,
        emissive: "#8fb8d4", emissiveIntensity: 0.10,
      });
      const matGarden = new THREE.MeshStandardMaterial({ roughness: 0.80, metalness: 0.04 });
      const matGardenGlow = new THREE.MeshBasicMaterial({ fog: true, toneMapped: false });
      const sandWater = new THREE.InstancedMesh(box, matWater, SAND_WATER_MAX);
      sandWater.frustumCulled = false;
      sandWater.visible = false;
      sandWater.count = 0;
      const sandGarden = new THREE.InstancedMesh(box, matGarden, SAND_GARDEN_MAX);
      sandGarden.castShadow = true;
      sandGarden.receiveShadow = true;
      sandGarden.frustumCulled = false;
      sandGarden.visible = false;
      sandGarden.count = 0;
      const sandGardenGlow = new THREE.InstancedMesh(box, matGardenGlow, SAND_GARDEN_GLOW_MAX);
      sandGardenGlow.frustumCulled = false;
      sandGardenGlow.visible = false;
      sandGardenGlow.count = 0;
      // Garden facade vocabulary owned by writeGardenKit (the generic
      // tower-tier writer must not stack these as buildings). "pagoda"
      // stays on the tier kit — it IS a tiered tower, reskinned there.
      const GARDEN_KIT_FACADES = new Set(["torii", "lantern", "bamboo", "maple", "sakura", "bonsai", "teahouse", "wall"]);
      // issue #256: ARCTIC polar-outpost facades are drawn by the arctic kit
      // writer (writeGardenKit batch) instead of the generic tier stacker.
      const ARCTIC_KIT_FACADES = new Set(["stilt-cabin", "prism-arch", "radio-mast", "glacial-ridge", "observatory", "lift-station"]);
      // issue #301: CHRISTMAS facade vocabulary owned by writeChristmasKit.
      // Mirrors GARDEN_KIT_FACADES so the generic tower-tier writer skips
      // these structures instead of painting them as grey city blocks with
      // neon green bands (cpal.border = #22c55e for this theme).
      const XMAS_KIT_FACADES = new Set(["chalet", "stall", "station", "pine", "greatfir", "fir", "woodshed", "fence"]);
      scene.add(sandGround, sandBlocks, sandGlow, sandTowers, sandTowerCut, sandCaps, sandStrips, sandWindows, sandPlumes, sandCars, sandPeople, sandCarLights, sandLamps, sandMarks, sandTraffic, sandTrains, sandCables, sandWater, sandGarden, sandGardenGlow);
      const sandCA = new THREE.Color(), sandCB = new THREE.Color();
      const sandTrace = new THREE.Color(), sandRock = new THREE.Color(), sandGlowC = new THREE.Color(), sandWinC = new THREE.Color();
      const sandCarsC = new THREE.Color(), sandPeopleC = new THREE.Color(), sandTrainC = new THREE.Color(), sandTrafficC = new THREE.Color();
      const sandRoad = new THREE.Color(), sandPlazaC = new THREE.Color(), sandCapC = new THREE.Color();
      const sandStructBody = new THREE.Color(), sandStructEdge = new THREE.Color();  // structure facade scratch (worm#83)
      const sandWaterC = new THREE.Color(), sandGardenC = new THREE.Color();   // garden pool scratch (worm#55)
      const sandMossC = new THREE.Color("#44704a");                            // moss terrace tint (worm#55)
      const sandRakedC = new THREE.Color("#c5bca8");                           // karesansui raked gravel (worm#55)
      const sandSnowC = new THREE.Color("#e8eef5");                            // drifted snow floor (issue #301)
      const sandIceC = new THREE.Color("#b9d5e8");                             // frozen pond ice (issue #301)
      const sandRakedGrooveC = new THREE.Color("#a89f8b");                     // karesansui rake groove (worm#55)
      const sandBandBuf = new Uint8Array(SAND_N);   // per-cell strata band (BAND.*), rebuild-local
      // worm#55: garden anchor state — collected per rebuild, read per frame
      function gardenSlots(n, extra) {
        // Object.assign keeps the `.n` live-count property in the inferred
        // type (checkJs flags custom props on bare arrays).
        return Object.assign(
          Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...(extra || {}) })),
          { n: 0 });
      }
      function makeGardenAnchors() {
        return {
          waters: gardenSlots(512),                                              // pond cells (koi + ripples)
          bridges: gardenSlots(64, { axis: 0, taper: 1 }),                       // taiko-bashi crossings
          lanterns: gardenSlots(128, { fx: 0, fy: 0, fz: 0, capY: 0, phase: 0 }), // ishidoro stone lanterns
          torii: gardenSlots(128, { axis: 0, span: 1, beamY: 0, phase: 0 }),     // vermillion gates
          bamboos: gardenSlots(128, { h: 1, stalks: 2, phase: 0, ox: [0, 0, 0, 0], oz: [0, 0, 0, 0] }),
          trees: gardenSlots(256, { h: 1, kind: 0 }),                            // maple / sakura / bonsai
          pagodas: gardenSlots(16, { fw: 1, fh: 1, h: 1, taper: 1 }),            // five-tier landmarks (snow caps)
        };
      }
      const gardenAnchors = makeGardenAnchors();
      const arenaGardenAnchors = makeGardenAnchors();
      const volcanoAnchors = makeVolcanoAnchors(), arenaVolcanoAnchors = makeVolcanoAnchors();
      // issue #250: christmas village anchors — pond ice, the train track bed,
      function xmasSlots(n, extra) {
        return Object.assign(
          Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...(extra || {}) })),
          { n: 0 });
      }
      function makeChristmasAnchors() {
        return {
          ponds: xmasSlots(4, { w: 0, d: 0 }),                          // skating pond ice
          tracks: xmasSlots(4, { axis: 0, from: 0, to: 0 }),            // steam-train runs
          firs: xmasSlots(4, { h: 0, crownY: 0, star: 0, starY: 0, lights: 0 }),  // decorated great fir
          lanterns: xmasSlots(32, { capY: 0, flameY: 0, phase: 0 }),    // lantern walk
          stalls: xmasSlots(8, { facing: 0, awningY: 0, phase: 0 }),    // market stalls
          chalets: xmasSlots(8, { doorZ: 0, roofY: 0, chimneyX: 0, chimneyY: 0 }),
          snowmen: xmasSlots(4, { h: 0, headY: 0 }),
          station: xmasSlots(2, {                                       // the M2 train berth
            deckY: 0, canopyY: 0, signX: 0, signY: 0, signZ: 0, berthX: 0, berthZ: 0, facing: 0,
          }),
        };
      }
      const christmasAnchors = makeChristmasAnchors();
      const arenaChristmasAnchors = makeChristmasAnchors();
      // issue #254: arctic outpost anchors consumed by N2/N3 rigs.
      function arcticSlots(n, extra) {
        return Object.assign(
          Array.from({ length: n }, () => ({ id: "", x: 0, y: 0, z: 0, ...(extra || {}) })),
          { n: 0 });
      }
      function makeArcticAnchors() {
        return {
          gen: 0,
          cableUpper: arcticSlots(1),                                     // ridge terminal eye
          cableLower: arcticSlots(4),                                     // village lift-station candidates
          pylons: arcticSlots(8, { baseY: 0, h: 0 }),                     // cable pylon waypoints
          dome: arcticSlots(4, { pivotY: 0, radius: 0, topY: 0 }),       // observatory domes
          floes: arcticSlots(24, { r: 0, w: 0, d: 0, yaw: 0 }),         // fjord sea-ice floes
          cabins: arcticSlots(16, { w: 0, d: 0, facing: 0, cableY: 0 }),  // gondolas on the wires
          chimneys: arcticSlots(16, { topY: 0 }),                         // hut stove pipes (smoke)
          beacon: arcticSlots(8, { tipY: 0, phase: 0 }),                  // radio-mast red beacons
          wildlife: arcticSlots(24, { kind: "" }),                        // penguin shelf spots
        };
      }
      const arenaArcticAnchors = makeArcticAnchors();
      const arcticAnchors = makeArcticAnchors();
      function resetArcticAnchors(a) {
        const pools = /** @type {Record<string, any>} */ (a);
        for (const k in pools) if (pools[k] && pools[k].n !== undefined) pools[k].n = 0;
        a.gen++;
      }
      // issue #256: one coherent lift pair per streamed window — the station
      // nearest the focus and its closest Observatory ridge dome — so the rig
      // cable, gondola, and Observe ascent shot read the same world pair.
      function pairArcticCable(a, fx, fz) {
        const lower = a.cableLower, domes = a.dome, upper = a.cableUpper;
        upper.n = 0;
        if (!lower.n || !domes.n) { lower.n = 0; return; }
        let si = 0, sd = Infinity;
        for (let i = 0; i < lower.n; i++) {
          const dx = lower[i].x - fx, dz = lower[i].z - fz;
          const d2 = dx * dx + dz * dz;
          if (d2 < sd) { sd = d2; si = i; }
        }
        const st = lower[si];
        let di = 0, dd = Infinity;
        for (let j = 0; j < domes.n; j++) {
          const dx = domes[j].x - st.x, dz = domes[j].z - st.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < dd) { dd = d2; di = j; }
        }
        if (si !== 0) Object.assign(lower[0], lower[si]);
        lower.n = 1;
        const dm = domes[di], ua = upper[0];
        ua.id = "observatory-dome"; ua.kind = "dome";
        ua.x = dm.x; ua.z = dm.z; ua.y = dm.topY; ua.gy = dm.gy;
        upper.n = 1;
      }
      const volcanoKit = createVolcanoKit(THREE, { box, dummy, scene, cx, cz, anchors: volcanoAnchors });
      function hasIslandKit() {
        return game.env.theme === "VOLCANO" && game.arch?.volcano?.style === "archipelago";
      }
      let sandStream = null, sandSeed = NaN;
      let sandArch = null;               // resolved architecture spec at last stream build (worm#83)
      let sandOX = 1e9, sandOY = 1e9;   // window origin = camera-focus cell at last rebuild
      let sandRev = -1;                 // chronicle rev at last rebuild (worm#66)
      let sandOvCount = 0;              // overlay cells drawn in the last rebuild (worm#66)
      let sandObs = null;               // obstacles preset the stream was built with (worm#61)
      let structCount = 0, landmarkCount = 0;   // structures drawn in the last rebuild (worm#83 census)
      const structDrawn = new Set();           // structure keys drawn in the last rebuild (dedup, worm#83)
      let appliedSandbox = false;
      // ---- worm#61 district state (pooled; zero per-frame allocation) -------
      const towerSlots = [];
      for (let i = 0; i < SAND_TOWER_MAX; i++) {
        towerSlots.push({ x: 0, y: 0, h: 0, w: 0, yaw: 0, h2: 0, r: 0, g: 0, b: 0, taper: 1, strips: 0, tall: false, gy: 0 });
      }
      let towerCount = 0;
      const towerCellMap = new Map();    // window-offset cell key -> tower slot index
      const cutMark = new Uint8Array(SAND_TOWER_MAX);
      const prevCutMark = new Uint8Array(SAND_TOWER_MAX);
      // ---- worm#83: generated-structure kit (worm#61 cutaway parity) --------
      const structSlots = [];
      for (let i = 0; i < SAND_STRUCT_MAX; i++) {
        structSlots.push({ id: "", key: "", ax: 0, ay: 0, fw: 1, fh: 1, height: 0, tiers: 1, facade: "", beacon: false, isLandmark: false, damaged: false, taper: 1, gy: 0, cut: 0, tall: false });
      }
      let structSlotCount = 0;
      const structCellMap = new Map();   // window-offset cell key -> struct slot index
      const structCutMark = new Uint8Array(SAND_STRUCT_MAX);
      const prevStructCutMark = new Uint8Array(SAND_STRUCT_MAX);
      const ventSlots = [];              // street-vent world positions for the plume pool
      for (let i = 0; i < VENT_LIST_MAX; i++) ventSlots.push({ wx: 0, wz: 0, wy: 0 });
      let ventCount = 0;
      // ---- CYBER living-city pedestrian pools (world-space, zero-alloc) ----
      // Street roamers + store-goers, rooftop patrols, and subway descenders.
      // Strictly gated to specs with cityLife (CYBER only — zero theme bleed).
      const PED_STREET_MAX = 72;
      const PED_ROOF_MAX = 40;
      const SUBWAY_MAX = 24;
      const pedStreetSlots = Array.from({ length: PED_STREET_MAX }, () => ({
        wx: 0, wz: 0, gy: 0, alongX: true, lo: 0, hi: 0, speed: 0.6, phase: 0,
        jacket: 0x22d3ee, head: 0xc9b394, hScale: 1, doorS: 0, hasDoor: false, doorSide: 1,
      }));
      let pedStreetCount = 0;
      const pedRoofSlots = Array.from({ length: PED_ROOF_MAX }, () => ({
        structIdx: -1, wx: 0, wz: 0, topY: 0, alongX: true, span: 1, speed: 0.3,
        phase: 0, jacket: 0x22d3ee, head: 0xc9b394, hScale: 1,
      }));
      let pedRoofCount = 0;
      const subwaySlots = Array.from({ length: SUBWAY_MAX }, () => ({
        wx: 0, wz: 0, gy: 0, alongX: true, dir: 1, seed: 0,
      }));
      let subwayCount = 0;
      const tallIdxBuf = new Int16Array(64);
      const sandSolidBuf = new Uint8Array(SAND_N);
      const sandOvBuf = new Uint8Array(SAND_N);
      // World Mutation Ledger (worm#106): per-cell COAT layer from the chunk
      // payload — surface code (0 = none, else COAT_CODE) + depth byte.
      const sandCoatBuf = new Uint8Array(SAND_N);
      const sandCoatAmtBuf = new Uint8Array(SAND_N);

      function hasCyberCityLife() {
        return !!(game.sandbox && game.arch && game.arch.cityLife && game.arch.cityLife.style === "cyber-tokyo");
      }

      function resetDistrictState() {
        towerCount = 0; ventCount = 0; structSlotCount = 0;
        pedStreetCount = 0; pedRoofCount = 0; subwayCount = 0;
        structCount = 0; landmarkCount = 0;
        towerCellMap.clear(); structCellMap.clear(); structDrawn.clear();
        cutMark.fill(0); prevCutMark.fill(0);
        structCutMark.fill(0); prevStructCutMark.fill(0);
        sandTowers.count = 0; sandTowerCut.count = 0; sandCaps.count = 0; sandStrips.count = 0;
        sandWindows.count = 0;
        sandCars.count = 0; sandPeople.count = 0; sandCarLights.count = 0; sandLamps.count = 0; sandMarks.count = 0; sandTraffic.count = 0; sandCables.count = 0; sandTrains.count = 0;
        sandPlumes.count = 0;
      }

      // Reactive floor field (issue #62): world-coordinate torus ring buffer
      // feeding trail/ripple/residue tints into the sand tiles below.
      const sandTrail = createTrailField();
      const sandBase = new Float32Array(SAND_N * 3);   // cached linear base tile colors
      let sandShadePrev = false;                        // trailing clear pass once the field goes idle
      // Residue tint targets per kind (index = RES_BY_NAME id): the same
      // per-kind reads as the arena residue decals, applied as tile-color
      // lerps scaled by deposit amount. Slot 0 = no residue (never tinted).
      const resTints = [null,
        new THREE.Color("#131b2b"),   // wet: dark, cool-soaked sand
        new THREE.Color("#e8f1fb"),   // snow: whitens as it accumulates
        new THREE.Color("#ff7a2f"),   // lava: crust glowing hotter with depth
        new THREE.Color("#9ca3af"),   // ash: grey dusting
        new THREE.Color("#f9a8d4"),   // petals: pink drift
        new THREE.Color("#191310"),   // scorch: charred dark
      ];
      const resTintGain = [0, 0.62, 0.85, 0.9, 0.6, 0.88, 0.75];
      // World Mutation Ledger (worm#106/107) COAT surface tints — high-contrast
      // theme-agnostic surface colors indexed by COAT_CODE (slot 0 = none):
      // water / snow / petals / ash / scorch.
      const coatTints = [null,
        new THREE.Color("#2b6cb0"),   // water: reflective wet puddle blue
        new THREE.Color("#f0f7ff"),   // snow: fresh white drift
        new THREE.Color("#f9a8d4"),   // petals: sakura pink carpet
        new THREE.Color("#94a3b8"),   // ash: pale volcanic ash dusting
        new THREE.Color("#7c2d12"),   // scorch: charred ember crust
      ];
      // Ambient-cue edge state (issue #62): district-ring membership with a
      // hysteresis band. Reset when sandbox mode flips so re-entry never
      // machine-guns a cue.
      let districtIn = null;

      // Live mood-morph tint for the streamed floor (issue #62). The sand
      const sandMoodA = new THREE.Color(), sandMoodB = new THREE.Color();
      let sandTintOn = false;
      function updateSandMoodTint(k, moodGrid, themeGrid) {
        if (k <= 0 || !moodGrid) {
          if (sandTintOn) {
            matSand.color.setRGB(1, 1, 1);
            matSandGlow.color.setRGB(1, 1, 1);
            sandTintOn = false;
          }
          return;
        }
        sandMoodA.set(themeGrid);
        sandMoodB.set(moodGrid);
        const tr = sandMoodA.r > 0 ? sandMoodB.r / sandMoodA.r : 1;
        const tg = sandMoodA.g > 0 ? sandMoodB.g / sandMoodA.g : 1;
        const tb = sandMoodA.b > 0 ? sandMoodB.b / sandMoodA.b : 1;
        matSand.color.setRGB(1 + (tr - 1) * k, 1 + (tg - 1) * k, 1 + (tb - 1) * k);
        matSandGlow.color.setRGB(matSand.color.r, matSand.color.g, matSand.color.b);
        sandTintOn = true;
      }

      function ensureSandStream() {
        const obs = game.env.obstacles || null;
        // Radius 5 chunks covers the worst-case 72-cell window (±SAND_HALF
        if (!sandStream || sandSeed !== game.seed || sandObs !== obs || sandArch !== game.arch) {
          sandStream = createChunkStream(game.seed, 5, game.chron, obs, game.arch, game.ledger);
          sandSeed = game.seed;
          sandObs = obs;
          sandArch = game.arch;
          sandOX = 1e9; sandOY = 1e9;
          resetDistrictState();
        }
      }

      // Re-instance the whole window when the camera focus crosses a cell
      function rebuildSandWindow(hx, hy) {
        ensureSandStream();
        const x0 = hx - SAND_HALF, y0 = hy - SAND_HALF;
        // The ground/skin template is per-theme data (SANDBOX_SKINS in
        const skin = sandboxSkin(game.env.theme);
        const strata = skin.groundY || null;
        const cpal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
        const obs = game.env.obstacles;
        const volcanoKitOn = hasIslandKit();
        // issue #256: ARCTIC glacier-outpost kit mounts only on its arch layer.
        const arcticKitOn = game.env.theme === "ARCTIC" &&
          !!(game.arch && game.arch.arctic && game.arch.arctic.style === "glacier-outpost");
        // The arctic kit replaces the city district chrome outright: no avenues,
        // street furniture, billboards, cars or torii under a polar outpost.
        const districts = !volcanoKitOn && !arcticKitOn && districtActive(obs);   // worm#61: district layer on?
        const cyberCity = hasCyberCityLife();    // CYBER-only Tokyo city life (zero theme bleed)
        // worm#55: the zen-garden kit mounts ONLY when the resolved
        const gardenKitOn = game.env.theme === "GARDEN" &&
          !!(game.arch && game.arch.garden && game.arch.garden.style === "zen");
        // issue #252: the christmas village kit mounts ONLY when the resolved
        // architecture spec carries the christmas layer (theme bleed guard).
        const xmasKitOn = game.env.theme === "CHRISTMAS" &&
          !!(game.arch && game.arch.christmas && game.arch.christmas.style === "alpine-market");
        // issue #301: swap the pond slab onto the light ice material for the
        // village; every other theme keeps the deep water material.
        sandWater.material = xmasKitOn ? matIce : matWater;
        // worm#55: rig anchor state resets with every rebuild (the cell loop
        // fills waters/bridges, writeGardenKit fills the kit anchors).
        gardenAnchors.waters.n = 0; gardenAnchors.bridges.n = 0;
        gardenAnchors.lanterns.n = 0; gardenAnchors.torii.n = 0;
        gardenAnchors.bamboos.n = 0; gardenAnchors.trees.n = 0; gardenAnchors.pagodas.n = 0;
        // issue #252: the christmas village anchor pools reset with every
        // streamed-window rebuild (the cell loop fills ponds from water band
        // cells, collectStructure fills the landmark/structure pools).
        for (const k of Object.keys(christmasAnchors)) christmasAnchors[k].n = 0;
        // issue #256: streamed ARCTIC anchor pools reset + generation bump per
        // window rebuild so consumers can prove staleness across evictions.
        if (arcticKitOn) resetArcticAnchors(arcticAnchors);
        const winChunks = sandStream.chunksInRect(x0, y0, SAND_WIN, SAND_WIN);
        // Performance: populate solid/overlay lookup from already-decoded chunks
        // instead of re-running cellAt() + archStructureAt() + overlayOf() 5,184 times.
        sandSolidBuf.fill(0);
        sandOvBuf.fill(0);
        sandCoatBuf.fill(0);
        sandCoatAmtBuf.fill(0);
        for (let ci = 0; ci < winChunks.length; ci++) {
          const ch = winChunks[ci];
          const bx = ch.cx * CHUNK, by = ch.cy * CHUNK;
          for (let ly = 0; ly < CHUNK; ly++) {
            const wy = by + ly;
            if (wy < y0 || wy >= y0 + SAND_WIN) continue;
            const rowOff = (wy - y0) * SAND_WIN - x0;
            const chRow = ly * CHUNK;
            for (let lx = 0; lx < CHUNK; lx++) {
              const wx = bx + lx;
              if (wx < x0 || wx >= x0 + SAND_WIN) continue;
              const gi0 = rowOff + wx;
              sandSolidBuf[gi0] = ch.solid[chRow + lx];
              if (ch.overlay) sandOvBuf[gi0] = ch.overlay[chRow + lx];
              if (ch.coat) {
                sandCoatBuf[gi0] = ch.coat[chRow + lx];
                sandCoatAmtBuf[gi0] = ch.coatAmt[chRow + lx];
              }
            }
          }
        }
        if (arcticKitOn) {
          matWater.color.set("#eaf8fd");
          matWater.emissive.set("#3a8499");
          matWater.emissiveIntensity = 0.14;
        } else {
          matWater.color.set("#16324a");
          matWater.emissive.set("#0a1e30");
          matWater.emissiveIntensity = 0.22;
        }
        sandCA.set(cpal.grid);
        sandCB.set(cpal.grid).multiplyScalar(skin.checkerDim);
        sandRoad.set(cpal.grid).multiplyScalar(0.42);        // avenue asphalt
        sandPlazaC.set(cpal.grid).multiplyScalar(1.22);      // plaza paving
        sandCapC.set("#dbeafe").lerp(sandCA.set(cpal.grid), 0.22);   // rooftop snow
        // Holographic cutaway tint follows the theme's phase treatment.
        matTowerCut.emissive.set(skin.phase.color);
        matTowerCut.emissiveIntensity = 0.16;
        let gi = 0;
        let wati = 0;   // worm#55: water slab instances (koi pond basins)
        for (let y = y0; y < y0 + SAND_WIN; y++) {
          for (let x = x0; x < x0 + SAND_WIN; x++) {
            // Issue #57: dissolve the window border. Chebyshev distance from
            const edge = Math.min(x - x0, x0 + SAND_WIN - 1 - x, y - y0, y0 + SAND_WIN - 1 - y);
            let taper = 1;
            if (edge < SAND_TAPER) { const t = edge / SAND_TAPER; taper = t * t * (3 - 2 * t); }
            const shrink = 0.3 + 0.7 * taper;
            // Issue #63 groundY hook: tile top rides the cell's ground height
            // (gy) instead of a flat y=0; flat themes read 0 everywhere.
            // issue #301: the strata basins drop cells far enough below their
            // neighbours that the directional sun can't reach them (no GI in
            // three.js) — those shadowed pockets were the black blobs. The village
            // sits on a near-flat drifted field instead.
            const gy = xmasKitOn
              ? ((hashCell(game.seed ^ 0x7a1ce5, x, y) % 7) - 3) * 0.02
              : (strata ? groundYAt(game.seed, x, y, strata) : 0);
            // worm#55: strata bands — koi pond basins (WATER) and moss terraces
            // (TERRACE), recorded per cell for shadeSandFloor's garden pass.
            const band = strata ? bandAt(game.seed, x, y, strata) : BAND.BASE;
            sandBandBuf[gi] = band;
            dummy.position.set(x - cx, -0.25 * shrink + gy, y - cz);   // taper opens gaps, not a cliff
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(0.96 * shrink, 0.5 * shrink, 0.96 * shrink);
            dummy.updateMatrix();
            sandGround.setMatrixAt(gi, dummy.matrix);
            tmpColor.copy(((x + y) & 1) ? sandCB : sandCA);
            const hsh = hashCell(game.seed, x, y);
            if (skin.traceTile && (hsh & 15) === 0) { sandTrace.set(skin.traceTile); tmpColor.lerp(sandTrace, 0.3); }
            else if (hsh % 17 === 0) tmpColor.multiplyScalar(0.86);
            // worm#61: the district grid reads in the ground itself — avenues
            // are dark asphalt corridors, plaza pockets lighter paving.
            if (districts) {
              const dc = districtOf(game.seed, x, y, obs);
              if (dc === DIST.AVENUE) tmpColor.lerp(sandRoad, 0.72);
              else if (dc === DIST.PLAZA) tmpColor.lerp(sandPlazaC, 0.5);
            }
            // Cached chunk payload reads (identical to cellAt/overlayOf, 0 extra hashes).
            if (sandSolidBuf[gi]) tmpColor.multiplyScalar(skin.solidDim);
            // Ground tint under chronicle structures (worm#66): boulevards
            // light up as neon road. (worm#106: the ruin/reclaim/beacon tints
            // went with their retired overlay codes.)
            const govCode = sandOvBuf[gi];
            if (govCode === OV.BOULEVARD) tmpColor.lerp(sandTrace.set(cpal.border), 0.32);
            // World Mutation Ledger (worm#106): COAT surface states tint the
            // ground — theme-agnostic surface colors, blended by deposit depth.
            const coatCode = sandCoatBuf[gi];
            if (coatCode) {
              const ct = coatTints[coatCode];
              if (ct) tmpColor.lerp(ct, 0.34 + 0.52 * (sandCoatAmtBuf[gi] / 255));
            }
            if (volcanoKitOn) {
              if (band === BAND.WATER) tmpColor.setHex(0x163847);
              else if (band === BAND.MAGMA) tmpColor.setHex(0x4a1f1a);
              else if (band === BAND.TERRACE) tmpColor.setHex(0x51414a);
              else tmpColor.lerp(sandTrace.setHex(0x1b1a20), 0.48);
              tmpColor.multiplyScalar(0.88 + (hsh & 31) * 0.008);
            } else if (arcticKitOn) {
              if (band === BAND.WATER) tmpColor.setHex(0x7fcbdf);
              else if (band === BAND.TERRACE) tmpColor.setHex(0xf2fbff);
              else tmpColor.setHex(0xd9eaf5);
              tmpColor.multiplyScalar(0.93 + (hsh & 15) * 0.007);
            } else if (band === BAND.WATER) tmpColor.multiplyScalar(0.55);
            // Issue #57: dissolve the tinted border into the horizon colour —
            // overlay tints fade out with the terrain, never as a slab edge.
            if (taper < 1) {
              tmpColor.multiplyScalar(0.35 + 0.65 * taper);
              tmpColor.lerp(matHorizon.color, 1 - taper);
            }
            // Cache the linear base color; shadeSandFloor() is the single
            // color path (base + trail/residue tints) for rebuild AND frame.
            sandBase[gi * 3] = tmpColor.r;
            sandBase[gi * 3 + 1] = tmpColor.g;
            sandBase[gi * 3 + 2] = tmpColor.b;
            // worm#55: koi pond — sunken water slab in the basin + rig
            // anchors (koi homes, rain ripples, taiko-bashi crossings).
            if (!volcanoKitOn && band === BAND.WATER) {
              if (wati < SAND_WATER_MAX) {
                dummy.position.set(x - cx, gy + 0.055, y - cz);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(0.98 * shrink, 0.11, 0.98 * shrink);
                dummy.updateMatrix();
                sandWater.setMatrixAt(wati, dummy.matrix);
                // issue #301: #16324a is near-black against drifted snow — the
                // "voids" were the ponds. Frozen skating rink instead.
                if (arcticKitOn) sandWaterC.set("#8fd6ea").multiplyScalar(0.8 + (hsh & 31) / 100);
                else if (xmasKitOn) sandWaterC.set("#cfe4f2").multiplyScalar(0.86 + (hsh & 31) / 300);
                else sandWaterC.set("#16324a").multiplyScalar(0.8 + (hsh & 31) / 100);
                if (taper < 1) { sandWaterC.multiplyScalar(0.35 + 0.65 * taper); sandWaterC.lerp(matHorizon.color, 1 - taper); }
                sandWater.setColorAt(wati, sandWaterC);
                wati++;
              }
              if (gardenKitOn) {
                if (gardenAnchors.waters.n < gardenAnchors.waters.length) {
                  const wa = gardenAnchors.waters[gardenAnchors.waters.n++];
                  wa.x = x - cx; wa.z = y - cz; wa.gy = gy;
                }
                if (gardenAnchors.bridges.n < gardenAnchors.bridges.length &&
                    bridgeAt(game.seed, x, y, strata)) {
                  const ba = gardenAnchors.bridges[gardenAnchors.bridges.n++];
                  ba.x = x - cx; ba.z = y - cz; ba.gy = gy;
                  ba.axis = hashCell(game.seed ^ 0x5a17e9b3, x, y) & 1;
                  ba.taper = taper;
                }
              }
              // issue #252: christmas skating-pond anchors from WATER band cells.
              if (xmasKitOn && christmasAnchors.ponds.n < christmasAnchors.ponds.length) {
                const pa = christmasAnchors.ponds[christmasAnchors.ponds.n++];
                pa.x = x - cx; pa.z = y - cz; pa.gy = gy;
              }
              // issue #256: sea-ice floes from streamed water-band cells.
              if (arcticKitOn && arcticAnchors.floes.n < arcticAnchors.floes.length &&
                  (hashCell(game.seed ^ 0x51f0e5, x, y) % 100) < 28) {
                const fa = arcticAnchors.floes[arcticAnchors.floes.n++];
                const fh = hashCell(game.seed ^ 0x9a1c3d, x, y);
                fa.x = x - cx; fa.z = y - cz; fa.y = gy;
                fa.w = 0.7 + (fh & 7) * 0.09; fa.d = 0.65 + ((fh >>> 4) & 7) * 0.08;
                fa.r = 0.35; fa.yaw = ((fh >>> 8) & 15) * 0.2;
              }
            }
            gi++;
          }
        }
        sandGround.count = SAND_N;
        sandGround.instanceMatrix.needsUpdate = true;
        // worm#55: water slabs finalize with the ground pass.
        sandWater.count = wati;
        sandWater.instanceMatrix.needsUpdate = true;
        if (sandWater.instanceColor) sandWater.instanceColor.needsUpdate = true;
        // Publish the new origin BEFORE shading: shadeSandFloor() maps tiles
        // to world cells through sandOX/sandOY for the trail/residue reads.
        if (volcanoKitOn) volcanoKit.terrain(game.seed, x0, y0, sandBandBuf, sandSolidBuf, sandOvBuf, strata);
        else volcanoKit.hide();
        sandOX = hx; sandOY = hy;
        // worm#124: the streamed window was just rebuilt around a new origin —
        // stamp the new anchor-pool identity so signature candidates collected
        // against the old window are provably stale.
        sigGeneration += 1;
        shadeSandFloor();

        // District blocks + decor props, instanced from the cached chunks.
        const hasArch = hasArchitecture(game.arch);
        structDrawn.clear();
        structCount = 0; landmarkCount = 0;
        structSlotCount = 0; structCellMap.clear();
        ventCount = 0; pedStreetCount = 0; pedRoofCount = 0; subwayCount = 0;
        let bi = 0, pi = 0, ti = 0, cari = 0, cli = 0, lmpi = 0, mki = 0;
        sandOvCount = 0;
        // Collect one generated structure into the kit pool (worm#83): the
        function collectStructure(st) {
          if (structSlotCount >= SAND_STRUCT_MAX) return;
          const s = structSlots[structSlotCount];
          s.id = st.id;
          s.key = st.key; s.ax = st.ax; s.ay = st.ay; s.fw = st.fw; s.fh = st.fh;
          s.height = st.height; s.tiers = st.tiers; s.facade = st.facade;
          s.beacon = !!st.beacon; s.isLandmark = !!st.isLandmark;
          // worm#106: World Mutation Ledger DAMAGE state — the writer pass
          // dims the body and drops the beacon light on damaged structures.
          s.damaged = !!st.damaged;
          // Same horizon dissolve as base terrain: border structures shrink
          // and dim into the fog instead of ending at a hard window edge.
          const ccx = st.ax + (st.fw - 1) / 2, ccz = st.ay + (st.fh - 1) / 2;
          const edge = Math.min(ccx - x0, x0 + SAND_WIN - 1 - ccx, ccz - y0, y0 + SAND_WIN - 1 - ccz);
          let taper = 1;
          if (edge < SAND_TAPER) { const t = edge / SAND_TAPER; taper = t * t * (3 - 2 * t); }
          s.taper = taper;
          // worm#63 doctrine: the structure rides its anchor cell's groundY
          // (flat themes: 0). Cutaway rule mirrors district towers — only
          // tall silhouettes (>= 2.5) ghost when the worm phases through.
          s.gy = strata ? groundYAt(game.seed, st.ax, st.ay, strata) : 0;
          s.tall = st.height >= 2.5;
          s.cut = 0;
          const idx = structSlotCount++;
          if (st.isLandmark) landmarkCount++; else structCount++;
          // Footprint cells index the slot for the cutaway pass (same
          // window-offset encoding as towerCellMap).
          for (let fx = st.ax; fx < st.ax + st.fw; fx++) {
            for (let fy = st.ay; fy < st.ay + st.fh; fy++) {
              structCellMap.set((fx - x0 + 8) * 256 + (fy - y0 + 8), idx);
            }
          }
          // CYBER rooftop pedestrians: reachable low-rise/mid-rise roofs get
          // animated rooftop patrols (mirrors non-sandbox citylife.js).
          if (cyberCity && !st.isLandmark && st.height >= 1.4 && st.height <= 7.8 && pedRoofCount < PED_ROOF_MAX) {
            const rh = hashCell(game.seed ^ 0x400f9ed, st.ax, st.ay);
            if ((rh % 100) < 42) {
              const rp = pedRoofSlots[pedRoofCount++];
              const nT = Math.max(1, st.tiers | 0);
              const topSetback = Math.max(0.35, 1 - (nT - 1) * 0.16);
              rp.structIdx = idx;
              rp.wx = ccx - cx;
              rp.wz = ccz - cz;
              rp.topY = s.gy + st.height * (0.5 + 0.5 * taper);
              rp.alongX = (rh & 1) === 0;
              rp.span = Math.max(0.45, ((rp.alongX ? st.fw : st.fh) * topSetback - 0.35) * 0.45);
              rp.speed = 0.26 + ((rh >>> 4) % 7) * 0.04;
              rp.phase = ((rh >>> 10) % 1000) / 1000 * 6.283;
              rp.jacket = PED_JACKET[(rh >>> 16) % PED_JACKET.length];
              rp.head = PED_SKIN[(rh >>> 20) % PED_SKIN.length];
              rp.hScale = 0.9 + ((rh >>> 22) % 3) * 0.08;
            }
          }
          // issue #256: ARCTIC streamed anchors from structures in this window.
          if (arcticKitOn) {
            const bx = ccx - cx, bz = ccz - cz;
            if (st.id === "lift-station" && arcticAnchors.cableLower.n < arcticAnchors.cableLower.length) {
              const la = arcticAnchors.cableLower[arcticAnchors.cableLower.n++];
              la.id = st.id; la.kind = "station"; la.x = bx; la.z = bz;
              la.y = s.gy + st.height * 0.72; la.gy = s.gy; la.topY = s.gy + st.height;
            } else if (st.id === "observatory-ridge") {
              if (arcticAnchors.dome.n < arcticAnchors.dome.length) {
                const dm = arcticAnchors.dome[arcticAnchors.dome.n++];
                dm.id = "observatory-dome"; dm.kind = "dome"; dm.x = bx; dm.z = bz;
                dm.y = s.gy; dm.gy = s.gy; dm.pivotY = s.gy + st.height * 0.78;
                dm.radius = Math.min(st.fw, st.fh) * 0.38;
                dm.topY = s.gy + st.height * 0.96;
              }
            } else if (st.id === "stilt-cabin" &&
                arcticAnchors.chimneys.n < arcticAnchors.chimneys.length) {
              const ch = arcticAnchors.chimneys[arcticAnchors.chimneys.n++];
              ch.x = bx + 0.35; ch.z = bz - 0.25; ch.topY = s.gy + st.height * 0.94;
              ch.phase = (st.ax * 13 + st.ay * 29) % 1000;
            } else if (st.id === "radio-mast" &&
                arcticAnchors.beacon.n < arcticAnchors.beacon.length) {
              const bc = arcticAnchors.beacon[arcticAnchors.beacon.n++];
              bc.id = st.id; bc.kind = "beacon"; bc.x = bx; bc.z = bz;
              bc.y = s.gy; bc.tipY = s.gy + st.height;
              bc.phase = (st.ax * 7 + st.ay * 11) % 1000;
            }
          }
          // issue #252: christmas village anchors from streamed structures.
          if (xmasKitOn) {
            const bx = ccx - cx, bz = ccz - cz;   // decentered world coords
            if (st.id === "great-fir" && christmasAnchors.firs.n < christmasAnchors.firs.length) {
              const fa = christmasAnchors.firs[christmasAnchors.firs.n++];
              fa.x = bx; fa.z = bz; fa.gy = s.gy;
              fa.h = st.height; fa.crownY = s.gy + st.height * 0.7;
              fa.star = 1; fa.starY = s.gy + st.height; fa.lights = 8;
            } else if (st.id === "timber-station" && christmasAnchors.station.n < christmasAnchors.station.length) {
              const sa = christmasAnchors.station[christmasAnchors.station.n++];
              sa.x = bx; sa.z = bz; sa.gy = s.gy;
              sa.kind = "station";   // the signature-shot reveal filters on this
              sa.deckY = s.gy; sa.canopyY = s.gy + st.height * 0.8;
              sa.signX = bx; sa.signY = s.gy + st.height; sa.signZ = bz;
              sa.berthX = bx; sa.berthZ = bz + 1.5; sa.facing = 0;
            } else if (st.id === "chalet" && christmasAnchors.chalets.n < christmasAnchors.chalets.length) {
              const ca = christmasAnchors.chalets[christmasAnchors.chalets.n++];
              ca.x = bx; ca.z = bz; ca.gy = s.gy;
              ca.doorZ = bz + 1.2; ca.roofY = s.gy + st.height;
              ca.chimneyX = bx - 1.0; ca.chimneyY = s.gy + st.height + 0.8;
            } else if (st.id === "market-stall" && christmasAnchors.stalls.n < christmasAnchors.stalls.length) {
              const ma = christmasAnchors.stalls[christmasAnchors.stalls.n++];
              ma.x = bx; ma.z = bz; ma.gy = s.gy;
              ma.facing = 0; ma.awningY = s.gy + st.height;
              ma.phase = (st.ax * 17 + st.ay * 31) % 1000;
            }
          }
        }
        for (const ch of winChunks) {
          for (let ly = 0; ly < CHUNK; ly++) {
            for (let lx = 0; lx < CHUNK; lx++) {
              const x = ch.cx * CHUNK + lx, y = ch.cy * CHUNK + ly;
              if (x < x0 || x >= x0 + SAND_WIN || y < y0 || y >= y0 + SAND_WIN) continue;
              const i = ly * CHUNK + lx;
              // Issue #63 groundY hook: blocks, props and chronicle monuments
              // anchor to the cell's ground height (flat themes: gy = 0).
              // issue #301: the strata basins drop cells far enough below their
              // neighbours that the directional sun can't reach them (no GI in
              // three.js) — those shadowed pockets were the black blobs. The
              // village sits on a near-flat drifted field instead.
              const gy = xmasKitOn
                ? ((hashCell(game.seed ^ 0x7a1ce5, x, y) % 7) - 3) * 0.02
                : (strata ? groundYAt(game.seed, x, y, strata) : 0);
              // ---- Per-world architecture (worm#83): the resolved spec owns
              if (hasArch) {
                const st = archStructureAt(game.seed, x, y, obs, game.arch, game.ledger);
                if (st) {
                  if (!structDrawn.has(st.key)) {
                    structDrawn.add(st.key);
                    collectStructure(st);
                  }
                  continue;
                }
              }
              // ---- World Scribe (worm#66 × worm#106): a chronicle overlay
              const ov = ch.overlay ? ch.overlay[i] : 0;
              if (ov) {
                sandOvCount++;
                const oh = ch.ovH[i] / 255, ot = ch.ovTint[i], of = ch.ovFlags[i];
                if (ov === OV.BOULEVARD) {
                  // High-score trail: neon boulevard strip; every few cells a
                  // mature-district pylon upgrades the road.
                  if (skin.glowProps && pi < SAND_GLOW_MAX) {
                    dummy.position.set(x - cx, 0.045 + gy, y - cz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(0.88, 0.09, 0.88);
                    dummy.updateMatrix();
                    sandGlow.setMatrixAt(pi, dummy.matrix);
                    sandGlowC.set(cpal.head).lerp(sandCA.set(cpal.border), ot / 3).multiplyScalar(0.85);
                    sandGlow.setColorAt(pi, sandGlowC);
                    pi++;
                    if (of & 2 && pi < SAND_GLOW_MAX) {
                      dummy.position.set(x - cx, 0.75 + gy, y - cz);
                      dummy.rotation.set(0, 0, 0);
                      dummy.scale.set(0.14, 1.5, 0.14);
                      dummy.updateMatrix();
                      sandGlow.setMatrixAt(pi, dummy.matrix);
                      sandGlowC.set(cpal.border);
                      sandGlow.setColorAt(pi, sandGlowC);
                      pi++;
                    }
                  } else if (bi < SAND_BLOCK_MAX) {
                    dummy.position.set(x - cx, 0.05 + gy, y - cz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(0.88, 0.1, 0.88);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    sandBlocks.setColorAt(bi, tmpColor.set(cpal.border).multiplyScalar(0.5));
                    bi++;
                  }
                }
                continue;
              }
              // Issue #57 edge dissolve (same curve as the ground tiles):
              // skyline blocks/props shrink + melt into the horizon at the
              // window border, or they'd silhouette the rectangular edge.
              const edge = Math.min(x - x0, x0 + SAND_WIN - 1 - x, y - y0, y0 + SAND_WIN - 1 - y);
              let taper = 1;
              if (edge < SAND_TAPER) { const t = edge / SAND_TAPER; taper = t * t * (3 - 2 * t); }
              const shrink = 0.3 + 0.7 * taper;
              if (ch.solid[i]) {
                // District towers only in spec-less worlds (worm#83): with an
                if (districts && !hasArch) {
                  // worm#61: solid cells ARE the district — multi-height
                  if (ti >= SAND_TOWER_MAX) continue;
                  const prof = towerAt(game.seed, x, y);
                  const tw = towerSlots[ti];
                  tw.x = x; tw.y = y; tw.h = prof.h; tw.w = prof.w;
                  tw.h2 = prof.h2; tw.tall = prof.tall; tw.taper = taper;
                  tw.yaw = (((prof.h2 >>> 4) % 5) - 2) * 0.035;
                  tw.strips = prof.h < 2.5 ? 1 : prof.h < 4.5 ? 2 : 3;
                  tw.gy = gy;
                  sandRock.set(cpal.rock).multiplyScalar((0.5 + prof.tier * 0.05) * skin.blockTint);
                  if (prof.tier >= 8) sandRock.lerp(sandCA.set(cpal.border), 0.1);   // crown towers pick up the neon read
                  tw.r = sandRock.r; tw.g = sandRock.g; tw.b = sandRock.b;
                  ti++;
                } else {
                  if (bi >= SAND_BLOCK_MAX) continue;
                  const v = ch.variant[i];
                  // issue #301: in the alpine kit a solid cell is a snow-covered
                  // drift, not a grey city block. Footprint and collision are
                  // unchanged — only the silhouette (low + wide) and the colour.
                  const drift = xmasKitOn;
                  const h = (drift ? 0.26 + (v % 3) * 0.12 : 0.9 + v * 0.45) * shrink;
                  const w = (drift ? 0.94 : 0.86 + (v & 1) * 0.06) * shrink;
                  dummy.position.set(x - cx, h / 2 - 0.02 + gy, y - cz);   // base anchored to the cell's ground
                  dummy.rotation.set(0, (v & 1) ? 0.12 : -0.09, 0);
                  dummy.scale.set(w, h, w);
                  dummy.updateMatrix();
                  sandBlocks.setMatrixAt(bi, dummy.matrix);
                  if (arcticKitOn) {
                    if (v === 3) sandRock.set("#8ed3e6").multiplyScalar(0.86 + (v * 0.04));
                    else sandRock.set((v & 1) ? "#cfe6f1" : "#b7d9e8");
                  } else if (drift) sandRock.set("#eef4fa").multiplyScalar(0.9 + (v % 4) * 0.03);
                  else if (v === 3) sandRock.set(cpal.border).multiplyScalar(0.72 * skin.blockTint);
                  else sandRock.set(cpal.rock).multiplyScalar((0.8 + v * 0.25) * skin.blockTint);
                  if (taper < 1) { sandRock.multiplyScalar(0.35 + 0.65 * taper); sandRock.lerp(matHorizon.color, 1 - taper); }
                  sandBlocks.setColorAt(bi, tmpColor.copy(sandRock));
                  bi++;
                }
              } else if (ch.props[i]) {
                const kind = ch.props[i];
                const hh = ch.propH[i] / 255;
                if (gardenKitOn) {
                  // worm#55 garden ground vocabulary: kind 1 = lantern post
                  const ghs = hashCell(game.seed, x, y);
                  if (kind === 1 && bi < SAND_BLOCK_MAX - 1 && pi < SAND_GLOW_MAX) {
                    const ph = (0.5 + hh * 0.4) * shrink;
                    dummy.position.set(x - cx, ph / 2 - 0.02 + gy, y - cz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(0.11 * shrink, ph, 0.11 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    tmpColor.set(cpal.rock).multiplyScalar(0.6);
                    if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor);
                    bi++;
                    dummy.position.set(x - cx, ph + 0.06 + gy, y - cz);
                    dummy.scale.set(0.16 * shrink, 0.14 * shrink, 0.16 * shrink);
                    dummy.updateMatrix();
                    sandGlow.setMatrixAt(pi, dummy.matrix);
                    sandGlowC.set("#ffb454");
                    if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                    sandGlow.setColorAt(pi, sandGlowC);
                    pi++;
                  } else if (kind === 2 && bi < SAND_BLOCK_MAX - 1) {
                    // Voxel stepping stone (saiseki) + occasional fern sprig
                    const ox = (((ghs >>> 5) % 100) / 100 - 0.5) * 0.26;
                    const oz = (((ghs >>> 13) % 100) / 100 - 0.5) * 0.26;
                    dummy.position.set(x - cx + ox, 0.045 + gy, y - cz + oz);
                    dummy.rotation.set(0, (((ghs >>> 4) % 7) - 3) * 0.08, 0);
                    dummy.scale.set(0.50 * shrink, 0.09, 0.44 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    tmpColor.set(cpal.rock).multiplyScalar(0.78 + (ghs & 15) / 64);
                    if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor);
                    bi++;
                  } else if (kind === 3 && bi < SAND_BLOCK_MAX - 2) {
                    // Detailed layered voxel moss mound + fern / flower bush
                    dummy.position.set(x - cx, 0.11 + gy, y - cz);
                    dummy.rotation.set(0, ((ghs >>> 6) % 5) * 0.22, 0);
                    dummy.scale.set(0.68 * shrink, 0.22, 0.62 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    tmpColor.copy(sandMossC).multiplyScalar(0.75 + (ghs & 31) / 80);
                    if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor);
                    bi++;
                    // Stepped foliage crown or blooming azalea tuft on top
                    dummy.position.set(x - cx + 0.06, 0.28 + gy, y - cz - 0.04);
                    dummy.scale.set(0.40 * shrink, 0.20, 0.36 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    tmpColor.set((ghs & 3) === 0 ? "#f9a8d4" : (ghs & 1) ? "#4d8a55" : "#3a6e43");
                    if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor);
                    bi++;
                  }
                } else if (arcticKitOn) {
                  // Polar ground props: snow drifts, ice shards and low slabs.
                  const ah = hashCell(game.seed ^ 0x4a7c1c, x, y);
                  if (kind === 1 && bi < SAND_BLOCK_MAX - 1) {
                    const ph = (0.75 + hh * 0.65) * shrink;
                    sandRock.set((ah & 1) ? "#a9d6e8" : "#bfe4f2");
                    dummy.position.set(x - cx, ph / 2 - 0.02 + gy, y - cz);
                    dummy.rotation.set(0, ((ah >>> 5) % 5) * 0.18, 0);
                    dummy.scale.set(0.2 * shrink, ph, 0.2 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    if (taper < 1) { sandRock.multiplyScalar(0.35 + 0.65 * taper); sandRock.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor.copy(sandRock)); bi++;
                    dummy.position.set(x - cx, 0.12 + gy, y - cz);
                    dummy.scale.set(0.48 * shrink, 0.24, 0.44 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    sandRock.set("#e3f2fa");
                    if (taper < 1) { sandRock.multiplyScalar(0.35 + 0.65 * taper); sandRock.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor.copy(sandRock)); bi++;
                  } else if (kind === 2 && bi < SAND_BLOCK_MAX) {
                    dummy.position.set(x - cx, (0.11 + hh * 0.12) * shrink + gy, y - cz);
                    dummy.rotation.set(0, ((ah >>> 4) % 7) * 0.14, 0);
                    dummy.scale.set((0.52 + hh * 0.2) * shrink, (0.24 + hh * 0.16) * shrink, (0.46 + hh * 0.18) * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    sandRock.set((ah & 1) ? "#f0f9fd" : "#dcedf6");
                    if (taper < 1) { sandRock.multiplyScalar(0.35 + 0.65 * taper); sandRock.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor.copy(sandRock)); bi++;
                  } else if (kind === 3 && bi < SAND_BLOCK_MAX) {
                    dummy.position.set(x - cx, 0.07 + gy, y - cz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(0.62 * shrink, 0.14, 0.58 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    sandRock.set("#d7eaf4");
                    if (taper < 1) { sandRock.multiplyScalar(0.35 + 0.65 * taper); sandRock.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor.copy(sandRock)); bi++;
                  }
                } else if (kind === 3) {
                  // Low slab decor (shares the standard-material block mesh).
                  if (bi < SAND_BLOCK_MAX) {
                    // issue #301: this cpal.rock slab was the dark grey cube
                    // scattered all over the village. Render it as snow-covered.
                    const xmasSlab = xmasKitOn;
                    dummy.position.set(x - cx, 0.21 * shrink + gy, y - cz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(0.7 * shrink, 0.42 * shrink, 0.7 * shrink);
                    dummy.updateMatrix();
                    sandBlocks.setMatrixAt(bi, dummy.matrix);
                    if (xmasSlab) tmpColor.set("#e2eaf3").multiplyScalar(0.9);
                    else tmpColor.set(cpal.rock).multiplyScalar(0.55 * skin.blockTint);
                    if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                    sandBlocks.setColorAt(bi, tmpColor);
                    bi++;
                  }
                } else if (skin.glowProps && pi < SAND_GLOW_MAX) {
                  // Neon pylon / floor stud: unlit glow props (glow skins).
                  const isPylon = kind === 1;
                  if (xmasKitOn && isPylon) {
                    // issue #301: a solid amber bar 1.5-2.8 tall read as a
                    // glowing stick. Village lamp post instead: dark timber post
                    // in the block mesh with a small warm lantern head on top.
                    const postH = (1.05 + hh * 0.55) * shrink;
                    if (bi < SAND_BLOCK_MAX) {
                      dummy.position.set(x - cx, postH / 2 - 0.02 + gy, y - cz);
                      dummy.rotation.set(0, 0, 0);
                      dummy.scale.set(0.13 * shrink, postH, 0.13 * shrink);
                      dummy.updateMatrix();
                      sandBlocks.setMatrixAt(bi, dummy.matrix);
                      tmpColor.set("#4a3728").multiplyScalar(0.95);
                      if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                      sandBlocks.setColorAt(bi, tmpColor);
                      bi++;
                    }
                    const headS = 0.3 * shrink;
                    dummy.position.set(x - cx, postH + headS / 2 - 0.02 + gy, y - cz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(headS, headS, headS);
                    dummy.updateMatrix();
                    sandGlow.setMatrixAt(pi, dummy.matrix);
                    sandGlowC.set("#ffcf7a");
                    if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                    sandGlow.setColorAt(pi, sandGlowC);
                    pi++;
                  } else {
                  const ph = (isPylon ? 1.5 + hh * 1.3 : 0.22) * shrink;
                  const pw = (isPylon ? 0.16 : 0.3) * shrink;
                  dummy.position.set(x - cx, ph / 2 - 0.02 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(pw, ph, pw);
                  dummy.updateMatrix();
                  sandGlow.setMatrixAt(pi, dummy.matrix);
                  // issue #301: cpal.border/cpal.head are neon green here — the
                  // bright green bars over the snow. Warm lantern amber instead.
                  if (xmasKitOn) sandGlowC.set((ch.propTint[i] & 1) ? "#f59e0b" : "#fbbf24");
                  else sandGlowC.set((ch.propTint[i] & 1) ? cpal.border : cpal.head);
                  // Fog-immune neon: dissolve via colour (no fog lever out here).
                  if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                  sandGlow.setColorAt(pi, sandGlowC);
                  pi++;
                  }
                } else if (bi < SAND_BLOCK_MAX) {
                  // Plain (non-glow) skin: pylons/studs render as lit dark
                  // blocks — same collision footprint, no neon.
                  const isPylon = kind === 1;
                  // issue #301: in the alpine kit these read as snow-covered
                  // rocks, not dark city studs. Same footprint, low + pale.
                  const xmasRock = xmasKitOn;
                  const ph = (xmasRock ? 0.22 + hh * 0.18 : isPylon ? 1.2 + hh * 1.0 : 0.18) * shrink;
                  const pw = (xmasRock ? 0.62 : isPylon ? 0.24 : 0.34) * shrink;
                  dummy.position.set(x - cx, ph / 2 - 0.02 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(pw, ph, pw);
                  dummy.updateMatrix();
                  sandBlocks.setMatrixAt(bi, dummy.matrix);
                  if (xmasRock) tmpColor.set("#e2eaf3").multiplyScalar(0.88 + hh * 0.2);
                  else tmpColor.set(cpal.rock).multiplyScalar(isPylon ? 0.62 : 0.45);
                  if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                  sandBlocks.setColorAt(bi, tmpColor);
                  bi++;
                }
              }
              // ---- worm#61: chunk district architecture ----------------------
              if (districts && !ch.solid[i] && !gardenKitOn) {
                const st = structureAt(game.seed, x, y, game.chron, obs, game.arch, game.ledger);
                if (st === ST.BILLBOARD && !xmasKitOn && bi < SAND_BLOCK_MAX - 1 && pi < SAND_GLOW_MAX) {
                  // post + glowing lore panel (district furniture; the
                  // chronicle lays no billboards since worm#109)
                  dummy.position.set(x - cx, 0.6 * shrink - 0.02 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(0.09, 1.2 * shrink, 0.09);
                  dummy.updateMatrix();
                  sandBlocks.setMatrixAt(bi, dummy.matrix);
                  tmpColor.set(cpal.rock).multiplyScalar(0.5 * skin.blockTint);
                  if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                  sandBlocks.setColorAt(bi, tmpColor);
                  bi++;
                  const nh = hashCell(game.seed ^ 0x3c9b41d, x, y);
                  dummy.position.set(x - cx, 1.45 * shrink + gy, y - cz);
                  dummy.rotation.set(0, (nh & 1) ? 0.3 : -0.3, 0);
                  dummy.scale.set(0.85 * shrink, 0.5 * shrink, 0.07);
                  dummy.updateMatrix();
                  sandGlow.setMatrixAt(pi, dummy.matrix);
                  sandGlowC.set((nh >>> 8) & 1 ? cpal.food : cpal.border).multiplyScalar(0.8);
                  if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                  sandGlow.setColorAt(pi, sandGlowC);
                  pi++;
                } else if (st === ST.MONORAIL_PYLON && !xmasKitOn && bi < SAND_BLOCK_MAX) {
                  // track support column (every fourth cell of a line)
                  dummy.position.set(x - cx, 1.5 * shrink - 0.02 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(0.2, 3.0 * shrink, 0.2);
                  dummy.updateMatrix();
                  sandBlocks.setMatrixAt(bi, dummy.matrix);
                  tmpColor.set(cpal.rock).multiplyScalar(0.5 * skin.blockTint);
                  if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                  sandBlocks.setColorAt(bi, tmpColor);
                  bi++;
                } else if (st === ST.STEAM_VENT && !xmasKitOn && bi < SAND_BLOCK_MAX) {
                  // flush street grate — the plume pool animates steam over it
                  dummy.position.set(x - cx, 0.015 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(0.55, 0.06, 0.55);
                  dummy.updateMatrix();
                  sandBlocks.setMatrixAt(bi, dummy.matrix);
                  tmpColor.set(cpal.rock).multiplyScalar(0.32);
                  sandBlocks.setColorAt(bi, tmpColor);
                  bi++;
                  if (ventCount < VENT_LIST_MAX) {
                    ventSlots[ventCount].wx = x - cx;
                    ventSlots[ventCount].wz = y - cz;
                    ventSlots[ventCount].wy = gy;
                    ventCount++;
                  }
                } else if (st === ST.SNOW_POCKET && skin.glowProps && skin.snowPocket !== false && pi < SAND_GLOW_MAX) {
                  // lit-snow pocket: a drift catching the district light.
                  dummy.position.set(x - cx, 0.0 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(0.72 * shrink, 0.14, 0.72 * shrink);
                  dummy.updateMatrix();
                  sandGlow.setMatrixAt(pi, dummy.matrix);
                  sandGlowC.set("#e0f2fe").lerp(sandCA.set(cpal.head), 0.18).multiplyScalar(0.5);
                  if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                  sandGlow.setColorAt(pi, sandGlowC);
                  pi++;
                }
                // elevated monorail decks along every third avenue line
                const md = xmasKitOn ? 0 : monorailDeckAt(x, y, obs);   // no elevated rail in the village (issue #301)
                if ((md & MONORAIL.X_LINE) && bi < SAND_BLOCK_MAX) {
                  dummy.position.set(x - cx, 3.1 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(1.06 * shrink, 0.15, 0.46 * shrink);
                  dummy.updateMatrix();
                  sandBlocks.setMatrixAt(bi, dummy.matrix);
                  tmpColor.set(cpal.rock).multiplyScalar(0.62 * skin.blockTint);
                  if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                  sandBlocks.setColorAt(bi, tmpColor);
                  bi++;
                }
                if ((md & MONORAIL.Z_LINE) && bi < SAND_BLOCK_MAX) {
                  dummy.position.set(x - cx, 3.1 + gy, y - cz);
                  dummy.rotation.set(0, 0, 0);
                  dummy.scale.set(0.46 * shrink, 0.15, 1.06 * shrink);
                  dummy.updateMatrix();
                  sandBlocks.setMatrixAt(bi, dummy.matrix);
                  tmpColor.set(cpal.rock).multiplyScalar(0.62 * skin.blockTint);
                  if (taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * taper); tmpColor.lerp(matHorizon.color, 1 - taper); }
                  sandBlocks.setColorAt(bi, tmpColor);
                  bi++;
                }
                // CYBER-only Tokyo/Shibuya street life (strictly gated on
                if (cyberCity) {
                  const distr = districtOf(game.seed, x, y, obs);
                  const avStep = avenueStep(obs);
                  const isAv = distr === DIST.AVENUE;
                  const zone = cyberNeighborhood(game.seed, x, y);
                  const isYellow = zone === "yellow";
                  const isPurple = zone === "purple";
                  const carHash = hashCell(game.seed ^ 0x51de51de, x, y);
                  let cellHasCar = false;
                  const fxm = avStep > 0 ? (((x % avStep) + avStep) % avStep) : 0;
                  const fym = avStep > 0 ? (((y % avStep) + avStep) % avStep) : 0;
                  const junction = isAv && avStep > 0 && fxm === 0 && fym === 0;
                  const alongX = fym === 0;
                  // Neon Torii Gate spanning avenue corridors (including the
                  // downtown gate north of spawn) — mirrors decor/cyber.js.
                  const isDowntownGate = isAv && avStep > 0 && x === 0 && y === -avStep;
                  const isProcGate = isAv && !isYellow && !junction && avStep > 0 &&
                    Math.max(Math.abs(x), Math.abs(y)) > SAFE_RADIUS + 2 &&
                    (((alongX ? fxm : fym) === Math.floor(avStep / 2)) &&
                    (hashCell(game.seed ^ 0x70f11e, x, y) % 100) < 12);
                  if ((isDowntownGate || isProcGate) && pi < SAND_GLOW_MAX - 6) {
                    const gx = x - cx, gz = y - cz;
                    const spanX = !alongX;   // gate straddles the avenue width
                    const pOff = 0.62;
                    // two neon-pink pillars
                    for (const side of [-1, 1]) {
                      dummy.position.set(gx + (spanX ? side * pOff : 0), 1.05 + gy, gz + (spanX ? 0 : side * pOff));
                      dummy.rotation.set(0, 0, 0);
                      dummy.scale.set(0.18, 2.1, 0.18);
                      dummy.updateMatrix();
                      sandGlow.setMatrixAt(pi, dummy.matrix);
                      sandGlowC.set(0xec4899).multiplyScalar(0.85);
                      if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                      sandGlow.setColorAt(pi, sandGlowC);
                      pi++;
                    }
                    // top kasagi beam
                    dummy.position.set(gx, 2.12 + gy, gz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(spanX ? 1.85 : 0.24, 0.2, spanX ? 0.24 : 1.85);
                    dummy.updateMatrix();
                    sandGlow.setMatrixAt(pi, dummy.matrix);
                    sandGlowC.set(0xec4899);
                    if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                    sandGlow.setColorAt(pi, sandGlowC);
                    pi++;
                    // lower nuki crossbeam
                    dummy.position.set(gx, 1.72 + gy, gz);
                    dummy.scale.set(spanX ? 1.55 : 0.16, 0.14, spanX ? 0.16 : 1.55);
                    dummy.updateMatrix();
                    sandGlow.setMatrixAt(pi, dummy.matrix);
                    sandGlowC.set(0xec4899).multiplyScalar(0.9);
                    if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                    sandGlow.setColorAt(pi, sandGlowC);
                    pi++;
                    // cyan center glyph plaque
                    dummy.position.set(gx, 1.9 + gy, gz);
                    dummy.scale.set(spanX ? 0.28 : 0.22, 0.34, spanX ? 0.22 : 0.28);
                    dummy.updateMatrix();
                    sandGlow.setMatrixAt(pi, dummy.matrix);
                    sandGlowC.set(0x22d3ee);
                    if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                    sandGlow.setColorAt(pi, sandGlowC);
                    pi++;
                    cellHasCar = true;   // keep torii clear of parked cars
                  }
                  // Subway stairwell entrance kiosk (on plazas or avenue shoulders):
                  // dark recessed stair pit + overhead metro sign + animated
                  // commuters descending underground in updateSandPeople().
                  if (!cellHasCar && !junction && (distr === DIST.PLAZA || (isAv && avStep > 0 && ((alongX ? fxm : fym) === 2))) &&
                      subwayCount < SUBWAY_MAX && bi < SAND_BLOCK_MAX - 2 && pi < SAND_GLOW_MAX - 1) {
                    const subH = hashCell(game.seed ^ 0x50b8a7, x, y);
                    if ((subH % 100) < (distr === DIST.PLAZA ? 28 : 11)) {
                      const subSide = ((subH >>> 6) & 1) ? 0.38 : -0.38;
                      const sx = x - cx + (alongX ? 0 : subSide);
                      const sz = y - cz + (alongX ? subSide : 0);
                      // dark recessed stairwell housing
                      dummy.position.set(sx, 0.26 + gy, sz);
                      dummy.rotation.set(0, alongX ? 0 : Math.PI / 2, 0);
                      dummy.scale.set(0.68, 0.52, 0.44);
                      dummy.updateMatrix();
                      sandBlocks.setMatrixAt(bi, dummy.matrix);
                      tmpColor.set(0x0b1020);
                      if (taper < 1) tmpColor.lerp(matHorizon.color, 1 - taper);
                      sandBlocks.setColorAt(bi, tmpColor);
                      bi++;
                      // canopy roof slab
                      dummy.position.set(sx, 0.72 + gy, sz);
                      dummy.scale.set(0.76, 0.08, 0.5);
                      dummy.updateMatrix();
                      sandBlocks.setMatrixAt(bi, dummy.matrix);
                      tmpColor.set(0x1e293b);
                      if (taper < 1) tmpColor.lerp(matHorizon.color, 1 - taper);
                      sandBlocks.setColorAt(bi, tmpColor);
                      bi++;
                      // glowing metro transit bar (cyan default, amber in yellow pockets, purple in purple pockets)
                      dummy.position.set(sx, 0.78 + gy, sz);
                      dummy.scale.set(0.62, 0.08, 0.14);
                      dummy.updateMatrix();
                      sandGlow.setMatrixAt(pi, dummy.matrix);
                      sandGlowC.set(isYellow ? 0xf59e0b : isPurple ? 0xa855f7 : 0x22d3ee);
                      if (taper < 1) sandGlowC.lerp(matHorizon.color, 1 - taper);
                      sandGlow.setColorAt(pi, sandGlowC);
                      pi++;
                      const sl = subwaySlots[subwayCount++];
                      sl.wx = sx; sl.wz = sz; sl.gy = gy;
                      sl.alongX = alongX;
                      sl.dir = ((subH >>> 9) & 1) ? 1 : -1;
                      sl.seed = subH;
                      cellHasCar = true;
                    }
                  }
                  if (isAv && !cellHasCar && !junction && avStep > 0 && (carHash % 100) < 16 && cari < SAND_CAR_MAX - 3 && cli < SAND_CARLIGHT_MAX - 2) {
                    const carSide = ((carHash >>> 8) & 1) ? 0.4 : -0.4;
                    const carWX = x - cx + (alongX ? 0 : carSide);
                    const carWZ = y - cz + (alongX ? carSide : 0);
                    const carRot = alongX ? 0 : Math.PI / 2;
                    const faceDir = ((carHash >>> 10) & 1) ? 1 : -1;
                    dummy.position.set(carWX, 0.13 + gy, carWZ);
                    dummy.rotation.set(0, carRot, 0);
                    dummy.scale.set(0.72, 0.22, 0.26);
                    dummy.updateMatrix();
                    sandCars.setMatrixAt(cari, dummy.matrix);
                    sandCarsC.set(CAR_BODY[(carHash >>> 4) % CAR_BODY.length]).multiplyScalar(0.72);
                    sandCars.setColorAt(cari, sandCarsC);
                    cari++;
                    dummy.position.set(carWX, 0.3 + gy, carWZ);
                    dummy.rotation.set(0, carRot, 0);
                    dummy.scale.set(0.36, 0.14, 0.22);
                    dummy.updateMatrix();
                    sandCars.setMatrixAt(cari, dummy.matrix);
                    sandCarsC.set(CAR_GLASS).multiplyScalar(((carHash >>> 12) & 1) ? 0.7 : 0.28);
                    sandCars.setColorAt(cari, sandCarsC);
                    cari++;
                    // head/tail light strips at the bumpers
                    const lfx = alongX ? faceDir * 0.37 : 0;
                    const lfz = alongX ? 0 : faceDir * 0.37;
                    dummy.position.set(carWX + lfx, 0.14 + gy, carWZ + lfz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(alongX ? 0.05 : 0.2, 0.06, alongX ? 0.2 : 0.05);
                    dummy.updateMatrix();
                    sandCarLights.setMatrixAt(cli, dummy.matrix);
                    sandCarsC.set(0xffe9b8);
                    sandCarLights.setColorAt(cli, sandCarsC);
                    cli++;
                    dummy.position.set(carWX - lfx, 0.14 + gy, carWZ - lfz);
                    dummy.rotation.set(0, 0, 0);
                    dummy.scale.set(alongX ? 0.05 : 0.2, 0.06, alongX ? 0.2 : 0.05);
                    dummy.updateMatrix();
                    sandCarLights.setMatrixAt(cli, dummy.matrix);
                    sandCarsC.set(0xff4466);
                    sandCarLights.setColorAt(cli, sandCarsC);
                    cli++;
                    cellHasCar = true;
                  }
                  // Register animated sidewalk roamers & store-goers (drawn
                  // every frame in true world space by updateSandPeople).
                  if ((distr === DIST.AVENUE || distr === DIST.PLAZA) && pedStreetCount < PED_STREET_MAX) {
                    const perHash = hashCell(game.seed ^ 0x9e7f3a1, x, y);
                    if ((perHash % 100) < 11) {
                      const ps = pedStreetSlots[pedStreetCount++];
                      const side = ((perHash >>> 6) & 1) ? 0.42 : -0.42;
                      const patrolHalf = 1.6 + ((perHash >>> 8) % 5) * 0.55;
                      ps.alongX = alongX;
                      ps.wx = x - cx + (alongX ? 0 : side);
                      ps.wz = y - cz + (alongX ? side : 0);
                      ps.gy = gy;
                      ps.lo = (alongX ? ps.wx : ps.wz) - patrolHalf;
                      ps.hi = (alongX ? ps.wx : ps.wz) + patrolHalf;
                      ps.speed = 0.48 + ((perHash >>> 11) % 8) * 0.06;
                      ps.phase = ((perHash >>> 14) % 1000) / 1000 * 6.283;
                      ps.jacket = PED_JACKET[(perHash >>> 18) % PED_JACKET.length];
                      ps.head = PED_SKIN[(perHash >>> 22) % PED_SKIN.length];
                      ps.hScale = 0.88 + ((perHash >>> 24) % 4) * 0.08;
                      ps.hasDoor = ((perHash >>> 5) % 3) !== 0;   // ~2/3 duck into adjacent storefronts
                      ps.doorS = (ps.lo + ps.hi) * 0.5 + (((perHash >>> 26) % 5) - 2) * 0.25;
                      ps.doorSide = side > 0 ? 1 : -1;
                    }
                  }
                  // Curb lamps: neighborhood-tinted (purple/cyan in Neon Core,
                  // warm amber/yellow in rougher districts).
                  if (isAv && !cellHasCar && avStep > 0 && lmpi < SAND_LAMP_MAX - 1) {
                    const lampHash = hashCell(game.seed ^ 0x1a49e7, x, y);
                    const alongCoord = alongX ? x : y;
                    if ((((alongCoord % 4) + 4) % 4) === 1 && (lampHash % 100) < 85) {
                      const lampSide = ((lampHash >>> 8) & 1) ? 0.47 : -0.47;
                      const poleOff = alongX ? 0 : lampSide;
                      const poleCross = alongX ? lampSide : 0;
                      dummy.position.set(x - cx + poleOff, 0.75 + gy, y - cz + poleCross);
                      dummy.rotation.set(0, 0, 0);
                      dummy.scale.set(0.06, 1.5, 0.06);
                      dummy.updateMatrix();
                      sandLamps.setMatrixAt(lmpi, dummy.matrix);
                      sandCarsC.set(0x2a3352);
                      sandLamps.setColorAt(lmpi, sandCarsC);
                      lmpi++;
                      dummy.position.set(x - cx + poleOff * 0.66, 1.5 + gy, y - cz + poleCross * 0.66);
                      dummy.rotation.set(0, 0, 0);
                      dummy.scale.set(0.16, 0.1, 0.16);
                      dummy.updateMatrix();
                      sandLamps.setMatrixAt(lmpi, dummy.matrix);
                      const lPal = isYellow ? LAMP_COL_YELLOW : isPurple ? LAMP_COL_PURPLE : LAMP_COL_CYBER;
                      sandCarsC.set(lPal[(lampHash >>> 11) % lPal.length]);
                      sandLamps.setColorAt(lmpi, sandCarsC);
                      lmpi++;
                    }
                  }
                  // Lane dashes down each avenue centreline (junctions clear).
                  if (isAv && avStep > 0 && mki < SAND_MARK_MAX - 1) {
                    const hasDash = alongX ? (fxm % 2 === 0) : (fym % 2 === 0);
                    if (!junction && hasDash) {
                      dummy.position.set(x - cx, 0.03 + gy, y - cz);
                      dummy.rotation.set(0, 0, 0);
                      dummy.scale.set(alongX ? 0.5 : 0.1, 0.03, alongX ? 0.1 : 0.5);
                      dummy.updateMatrix();
                      sandMarks.setMatrixAt(mki, dummy.matrix);
                      sandCarsC.set(isYellow ? 0x9a7b4f : 0x22a7c8);
                      sandMarks.setColorAt(mki, sandCarsC);
                      mki++;
                    }
                  }
                }
              }
            }
          }
        }
        if (arcticKitOn) pairArcticCable(arcticAnchors, hx - cx, hy - cz);
        sandBlocks.count = bi;
        sandGlow.count = pi;
        sandBlocks.instanceMatrix.needsUpdate = true;
        if (sandBlocks.instanceColor) sandBlocks.instanceColor.needsUpdate = true;
        sandGlow.instanceMatrix.needsUpdate = true;
        if (sandGlow.instanceColor) sandGlow.instanceColor.needsUpdate = true;
        sandCars.count = cari;
        sandCarLights.count = cli;
        sandLamps.count = lmpi;
        sandMarks.count = mki;
        sandCars.instanceMatrix.needsUpdate = true;
        if (sandCars.instanceColor) sandCars.instanceColor.needsUpdate = true;
        if (!cyberCity) {
          sandPeople.count = 0;
          sandTraffic.count = 0;
          sandTrains.count = 0;
          sandCables.count = 0;
        }
        sandCarLights.instanceMatrix.needsUpdate = true;
        if (sandCarLights.instanceColor) sandCarLights.instanceColor.needsUpdate = true;
        sandLamps.instanceMatrix.needsUpdate = true;
        if (sandLamps.instanceColor) sandLamps.instanceColor.needsUpdate = true;
        sandMarks.instanceMatrix.needsUpdate = true;
        if (sandMarks.instanceColor) sandMarks.instanceColor.needsUpdate = true;
        towerCount = ti;
        // worm#61: spatial index for the cutaway pass, then first kit write
        // (towers render in the same frame the window rebuilds). worm#83:
        // generated structures join the same index + first write.
        towerCellMap.clear();
        for (let t = 0; t < towerCount; t++) {
          const tw = towerSlots[t];
          towerCellMap.set((tw.x - x0 + 8) * 256 + (tw.y - y0 + 8), t);
        }
        computeTowerCutMarks();
        computeStructCutMarks();
        writeTowerKits();
        writeGardenKit();   // worm#55: dense high-detail voxel zen-garden kit
        writeChristmasKit(); // issue #301: alpine christmas market kit
        prevCutMark.set(cutMark);
        prevStructCutMark.set(structCutMark);
      }

      // Fast allocation-free segment-vs-AABB intersection test (slab method)
      function rayHitsBox(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ) {
        let tmin = 0.04, tmax = 0.96;
        if (Math.abs(dx) < 1e-6) {
          if (ox < minX || ox > maxX) return false;
        } else {
          const inv = 1 / dx;
          let t1 = (minX - ox) * inv, t2 = (maxX - ox) * inv;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tmin) tmin = t1;
          if (t2 < tmax) tmax = t2;
          if (tmin > tmax) return false;
        }
        if (Math.abs(dy) < 1e-6) {
          if (oy < minY || oy > maxY) return false;
        } else {
          const inv = 1 / dy;
          let t1 = (minY - oy) * inv, t2 = (maxY - oy) * inv;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tmin) tmin = t1;
          if (t2 < tmax) tmax = t2;
          if (tmin > tmax) return false;
        }
        if (Math.abs(dz) < 1e-6) {
          if (oz < minZ || oz > maxZ) return false;
        } else {
          const inv = 1 / dz;
          let t1 = (minZ - oz) * inv, t2 = (maxZ - oz) * inv;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tmin) tmin = t1;
          if (t2 < tmax) tmax = t2;
          if (tmin > tmax) return false;
        }
        return true;
      }

      // Building see-through cutaway toggle (default per theme: true for CYBER,
      // false for GARDEN; user can override via the HUD Cutaway toggle).
      let cutawayEnabled = defaultCutawayOf(game.env.theme);
      function setCutawayEnabled(v) {
        const next = !!v;
        if (next === cutawayEnabled) return;
        cutawayEnabled = next;
        if (game.sandbox && (towerCount > 0 || structSlotCount > 0)) {
          computeTowerCutMarks();
          computeStructCutMarks();
          prevCutMark.set(cutMark);
          prevStructCutMark.set(structCutMark);
          writeTowerKits();
        }
      }

      // ---- worm#61: tall-structure cutaway ----------------------------------
      function computeTowerCutMarks() {
        cutMark.fill(0, 0, towerCount);
        if (!cutawayEnabled || !game.sandbox || !game.worm.length || towerCount === 0) return;
        const x0 = sandOX - SAND_HALF, y0 = sandOY - SAND_HALF;
        const worm = game.worm;
        for (let i = 0; i < worm.length; i++) {
          const s = worm[i];
          // Towers only exist inside the streamed window — skip distant body.
          if (s.x < x0 - 2 || s.x > x0 + SAND_WIN + 1 || s.y < y0 - 2 || s.y > y0 + SAND_WIN + 1) continue;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const t = towerCellMap.get((s.x + dx - x0 + 8) * 256 + (s.y + dy - y0 + 8));
              if (t !== undefined && towerSlots[t].tall) cutMark[t] = 1;
            }
          }
        }
        // Camera-to-worm occlusion pass: any tall tower between camera and head
        // (or lead segments) fades see-through.
        const ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
        const headS = worm[0];
        const dx0 = (headS.x - cx) - ox, dy0 = 0.45 - oy, dz0 = (headS.y - cz) - oz;
        for (let t = 0; t < towerCount; t++) {
          if (cutMark[t]) continue;
          const tw = towerSlots[t];
          if (!tw.tall) continue;
          const wx = tw.x - cx, wz = tw.y - cz, hw = tw.w * 0.5 + 0.35;
          if (rayHitsBox(ox, oy, oz, dx0, dy0, dz0, wx - hw, tw.gy, wz - hw, wx + hw, tw.gy + tw.h, wz + hw)) {
            cutMark[t] = 1;
          }
        }
      }

      // worm#83: same pass for generated spec structures — tall ones
      // (>= 2.5) overlapping the worm OR standing between the camera and the
      // worm ghost into the holographic mesh so skyscrapers never blind play.
      function computeStructCutMarks() {
        structCutMark.fill(0, 0, structSlotCount);
        if (!cutawayEnabled || !game.sandbox || !game.worm.length || structSlotCount === 0) return;
        const x0 = sandOX - SAND_HALF, y0 = sandOY - SAND_HALF;
        const worm = game.worm;
        for (let i = 0; i < worm.length; i++) {
          const s = worm[i];
          if (s.x < x0 - 2 || s.x > x0 + SAND_WIN + 1 || s.y < y0 - 2 || s.y > y0 + SAND_WIN + 1) continue;
          const pad = i === 0 ? 1 : 0;
          for (let dy = -pad; dy <= pad; dy++) {
            for (let dx = -pad; dx <= pad; dx++) {
              const t = structCellMap.get((s.x + dx - x0 + 8) * 256 + (s.y + dy - y0 + 8));
              if (t !== undefined && structSlots[t].tall) structCutMark[t] = 1;
            }
          }
        }
        // Camera-to-worm occlusion cutaway: test sightlines from camera to
        // head + lead body point (worm[0], worm[3]) against actual building bounds.
        const ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
        const wLen = worm.length;
        const s0 = worm[0];
        const s1 = wLen > 3 ? worm[3] : null;
        const dx0 = (s0.x - cx) - ox, dy0 = 0.45 - oy, dz0 = (s0.y - cz) - oz;
        const dx1 = s1 ? (s1.x - cx) - ox : 0, dy1 = s1 ? 0.45 - oy : 0, dz1 = s1 ? (s1.y - cz) - oz : 0;
        for (let t = 0; t < structSlotCount; t++) {
          if (structCutMark[t]) continue;
          const st = structSlots[t];
          if (!st.tall) continue;
          const minX = st.ax - 0.35 - cx, maxX = st.ax + st.fw - 0.65 - cx;
          const minZ = st.ay - 0.35 - cz, maxZ = st.ay + st.fh - 0.65 - cz;
          const minY = st.gy, maxY = st.gy + st.height;
          if (rayHitsBox(ox, oy, oz, dx0, dy0, dz0, minX, minY, minZ, maxX, maxY, maxZ) ||
              (s1 && rayHitsBox(ox, oy, oz, dx1, dy1, dz1, minX, minY, minZ, maxX, maxY, maxZ))) {
            structCutMark[t] = 1;
          }
        }
      }

      // ---- worm#182 (I5): CYBER landmark site — anchor + cutaway state -------
      let siteAnchorCache = { theme: "", seed: NaN, arch: null, site: null };
      function siteAnchorFor() {
        const seed = game.seed | 0;
        if (siteAnchorCache.theme !== game.env.theme || siteAnchorCache.seed !== seed ||
            siteAnchorCache.arch !== game.arch) {
          siteAnchorCache = {
            theme: game.env.theme, seed, arch: game.arch,
            site: findLandmarkSite({ theme: game.env.theme, seed, arch: game.arch }),
          };
        }
        return siteAnchorCache.site;
      }
      // Cutaway request, mirroring the worm#61 tall-structure policy: the site
      function siteCutawayFor(anch) {
        if (!cutawayEnabled || !game.sandbox || !game.worm.length) return false;
        const hw = SITE_FOOTPRINT.hw, hh = SITE_FOOTPRINT.hh;
        for (const s of game.worm) {
          if (Math.abs(s.x - anch.x) <= hw + 1 && Math.abs(s.y - anch.y) <= hh + 1) return true;
        }
        const ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
        const headS = game.worm[0];
        const dx0 = (headS.x - cx) - ox, dy0 = 0.45 - oy, dz0 = (headS.y - cz) - oz;
        const wx = anch.x - cx, wz = anch.y - cz;
        return rayHitsBox(ox, oy, oz, dx0, dy0, dz0,
          wx - hw, anch.gy, wz - hh, wx + hw, anch.gy + SITE_HEIGHT, wz + hh);
      }
      // Per-frame site state (zero allocation): the anchor is window-gated
      const siteState = { anchor: null, cut: false };
      function siteFrameState() {
        siteState.anchor = null; siteState.cut = false;
        if (!game.sandbox || game.env.theme !== "CYBER" || !isCyberSiteArch(game.arch)) return siteState;
        const anch = siteAnchorFor();
        if (!anch || !storyInWindow(anch.x, anch.y)) return siteState;
        siteState.anchor = anch;
        siteState.cut = siteCutawayFor(anch);
        return siteState;
      }

      // ---- worm#193 (J6): GARDEN cedar site — anchor + cutaway state ---------
      let gardenSiteAnchorCache = { theme: "", seed: NaN, arch: null, site: null };
      function gardenSiteAnchorFor() {
        const seed = game.seed | 0;
        if (gardenSiteAnchorCache.theme !== game.env.theme || gardenSiteAnchorCache.seed !== seed ||
            gardenSiteAnchorCache.arch !== game.arch) {
          gardenSiteAnchorCache = {
            theme: game.env.theme, seed, arch: game.arch,
            site: findGardenSite({ theme: game.env.theme, seed, arch: game.arch }),
          };
        }
        return gardenSiteAnchorCache.site;
      }
      // Cutaway request, mirroring the worm#61 tall-structure policy: the site
      function gardenSiteCutawayFor(anch) {
        if (!cutawayEnabled || !game.sandbox || !game.worm.length) return false;
        const hw = GARDEN_SITE_FOOTPRINT.hw, hh = GARDEN_SITE_FOOTPRINT.hh;
        for (const s of game.worm) {
          if (Math.abs(s.x - anch.x) <= hw + 1 && Math.abs(s.y - anch.y) <= hh + 1) return true;
        }
        const ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
        const headS = game.worm[0];
        const dx0 = (headS.x - cx) - ox, dy0 = 0.45 - oy, dz0 = (headS.y - cz) - oz;
        const wx = anch.x - cx, wz = anch.y - cz;
        return rayHitsBox(ox, oy, oz, dx0, dy0, dz0,
          wx - hw, anch.gy, wz - hh, wx + hw, anch.gy + GARDEN_SITE_HEIGHT, wz + hh);
      }
      // Per-frame site state (zero allocation): the anchor is window-gated
      const gardenSiteState = { anchor: null, cut: false };
      function gardenSiteFrameState() {
        gardenSiteState.anchor = null; gardenSiteState.cut = false;
        if (!game.sandbox || game.env.theme !== "GARDEN" || !isGardenSiteArch(game.arch)) return gardenSiteState;
        const anch = gardenSiteAnchorFor();
        if (!anch || !storyInWindow(anch.x, anch.y)) return gardenSiteState;
        gardenSiteState.anchor = anch;
        gardenSiteState.cut = gardenSiteCutawayFor(anch);
        return gardenSiteState;
      }

      // ---- worm#194 (K5): VOLCANO headland — anchor + cutaway ----
      // The one seasonal headland a streamed island revisit preserves: the
      // frozen shore art + coast lamp line at ONE reproducible world anchor
      // (findVolcanoHeadland, cached per generation), bound to the LOADED
      // WINDOW (storyInWindow) and the confirmed season seam (volcanoSeason-
      // Confirmed: URL > landmark stage > default). Scenery only — the rig
      // never reads the worm; the renderer passes the cutaway request.
      let headlandAnchorCache = { theme: "", seed: NaN, arch: null, site: null };
      function headlandAnchorFor() {
        const seed = game.seed | 0;
        if (headlandAnchorCache.theme !== game.env.theme || headlandAnchorCache.seed !== seed ||
            headlandAnchorCache.arch !== game.arch) {
          headlandAnchorCache = {
            theme: game.env.theme, seed, arch: game.arch,
            site: findVolcanoHeadland({ theme: game.env.theme, seed, arch: game.arch }),
          };
        }
        return headlandAnchorCache.site;
      }
      // Cutaway request, mirroring the worm#61 tall-structure policy: the
      // headland's lamp line is the tallest point (HEIGHT 1 above the seat).
      function headlandCutawayFor(anch) {
        if (!cutawayEnabled || !game.sandbox || !game.worm.length) return false;
        const hw = VOLCANO_HEADLAND_FOOTPRINT.hw, hh = VOLCANO_HEADLAND_FOOTPRINT.hh;
        for (const s of game.worm) {
          if (Math.abs(s.x - anch.x) <= hw + 1 && Math.abs(s.y - anch.y) <= hh + 1) return true;
        }
        const ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
        const headS = game.worm[0];
        const dx0 = (headS.x - cx) - ox, dy0 = 0.45 - oy, dz0 = (headS.y - cz) - oz;
        const wx = anch.x - cx, wz = anch.y - cz;
        return rayHitsBox(ox, oy, oz, dx0, dy0, dz0,
          wx - hw, anch.gy, wz - hh, wx + hw, anch.gy + VOLCANO_HEADLAND_HEIGHT, wz + hh);
      }
      // Per-frame headland state (zero allocation): window-gated like the
      // garden site; the season rides the CONFIRMED seam (snap, never anim).
      const headlandState = { anchor: null, cut: false, season: null };
      function headlandFrameState() {
        headlandState.anchor = null; headlandState.cut = false; headlandState.season = null;
        if (!game.sandbox || game.env.theme !== "VOLCANO" || !isVolcanoHeadlandArch(game.arch)) return headlandState;
        const anch = headlandAnchorFor();
        if (!anch || !storyInWindow(anch.x, anch.y)) return headlandState;
        headlandState.anchor = anch;
        headlandState.cut = headlandCutawayFor(anch);
        headlandState.season = volcanoSeasonConfirmed();
        return headlandState;
      }

      // ---- worm#264 (P1 massing study): CYBER arcology — anchor + cutaway ----
      let arcologyAnchorCache = { theme: "", seed: NaN, arch: null, site: null };
      function arcologyAnchorFor() {
        const seed = game.seed | 0;
        if (arcologyAnchorCache.theme !== game.env.theme || arcologyAnchorCache.seed !== seed ||
            arcologyAnchorCache.arch !== game.arch) {
          arcologyAnchorCache = {
            theme: game.env.theme, seed, arch: game.arch,
            site: findArcologySite({ theme: game.env.theme, seed, arch: game.arch }),
          };
        }
        return arcologyAnchorCache.site;
      }
      // Cutaway request, mirroring the worm#61 tall-structure policy: the
      // massing fades when a worm segment overlaps its footprint (sandbox) OR
      // the camera-to-worm sightline crosses its world bounds.
      function arcologyCutawayFor(mode, anchor) {
        if (!cutawayEnabled || !game.worm.length) return false;
        if (mode === "sandbox") {
          const hw = ARC_FOOTPRINT.hw, hh = ARC_FOOTPRINT.hh;
          for (const s of game.worm) {
            if (Math.abs(s.x - anchor.x) <= hw + 1 && Math.abs(s.y - anchor.y) <= hh + 1) return true;
          }
        }
        const b = arcologyWorldBounds(mode, anchor, cx, cz);
        const ox = camera.position.x, oy = camera.position.y, oz = camera.position.z;
        const headS = game.worm[0];
        const dx0 = (headS.x - cx) - ox, dy0 = 0.45 - oy, dz0 = (headS.y - cz) - oz;
        return rayHitsBox(ox, oy, oz, dx0, dy0, dz0, b.x0, b.y0, b.z0, b.x1, b.y1, b.z1);
      }
      /** @type {{mode: "arena"|"sandbox", anchor: any, cut: boolean, stage: string}} */
      const arcologyState = { mode: "arena", anchor: null, cut: false, stage: "near-complete" };
      function arcologyFrameState() {
        arcologyState.anchor = null; arcologyState.cut = false;
        arcologyState.mode = game.sandbox ? "sandbox" : "arena";
        // Test-only stage seam (headless stills); the product default is
        // near-complete. Unknown values fall back to the default.
        const seam = typeof window !== "undefined" ? window.__arcologyStage : null;
        arcologyState.stage = seam === "early" || seam === "active" || seam === "near-complete"
          ? seam : "near-complete";
        if (game.env.theme !== "CYBER" || !isCyberArcologyArch(game.arch)) return arcologyState;
        if (game.sandbox) {
          const anch = arcologyAnchorFor();
          if (!anch || !storyInWindow(anch.x, anch.y)) return arcologyState;
          arcologyState.anchor = anch;
          arcologyState.cut = arcologyCutawayFor("sandbox", anch);
        } else {
          arcologyState.cut = arcologyCutawayFor("arena", null);
        }
        return arcologyState;
      }
      // Screen-bounds evidence (worm#264 acceptance): project the massing world
      function arcologyProject(wx, wy, wz) {
        const v = new THREE.Vector3(wx, wy, wz).project(camera);
        return { x: (v.x + 1) / 2, y: (1 - v.y) / 2, z: v.z, inFront: v.z > -1 && v.z < 1 };
      }
      function arcologyScreenMetrics() {
        const mode = game.sandbox ? "sandbox" : "arena";
        const anchor = mode === "sandbox" ? arcologyAnchorFor() : null;
        const themed = game.env.theme === "CYBER" && isCyberArcologyArch(game.arch);
        const active = themed && (mode === "arena"
          || Boolean(anchor && storyInWindow(anchor.x, anchor.y)));
        if (!active) return { active: false, mode, themed };
        const b = arcologyWorldBounds(mode, anchor, cx, cz);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        let anyInFront = false, allInFront = true;
        const corners = [];
        for (const px of [b.x0, b.x1])
          for (const py of [b.y0, b.y1])
            for (const pz of [b.z0, b.z1]) {
              const p = arcologyProject(px, py, pz);
              corners.push(p);
              if (p.inFront) {
                anyInFront = true;
                minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
                minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
              } else allInFront = false;
            }
        // Same-distance ordinary-roofline reference: the tallest ordinary CYBER
        const refWorld = mode === "arena"
          ? { x: (b.x0 + b.x1) / 2, z: (b.z0 + b.z1) / 2 }
          : { x: anchor.x - cx, z: anchor.y - cz };
        const roofRef = arcologyProject(refWorld.x, 11.5, refWorld.z);
        const head = game.worm[0];
        const wormScreen = head ? arcologyProject(head.x - cx, 0.45, head.y - cz) : null;
        const centerX = (b.x0 + b.x1) / 2, centerZ = (b.z0 + b.z1) / 2;
        const depth = Math.hypot(centerX - camera.position.x,
          (b.y0 + b.y1) / 2 - camera.position.y, centerZ - camera.position.z);
        const topScreen = arcologyProject(centerX, b.y1, centerZ);
        // Honest viewport share: clip the projected bounds to the frame before
        // area (the raw bbox product overstates when the massing overflows the
        // frame — a cropped spire must not report share > 1).
        const clipL = Math.max(0, minX), clipR = Math.min(1, maxX);
        const clipT = Math.max(0, minY), clipB = Math.min(1, maxY);
        const share = Math.max(0, clipR - clipL) * Math.max(0, clipB - clipT);
        return {
          active: true, mode, themed,
          bounds: { left: minX, top: minY, right: maxX, bottom: maxY },
          share: +share.toFixed(4),
          croppedTop: !allInFront || corners.some((p) => p.inFront && p.y < 0),
          croppedBottom: corners.some((p) => p.inFront && p.y > 1),
          croppedLeft: corners.some((p) => p.inFront && p.x < 0),
          croppedRight: corners.some((p) => p.inFront && p.x > 1),
          anyInFront, allInFront,
          depth: +depth.toFixed(2),
          topScreen,
          roofRef,
          heightRatio: roofRef.inFront && topScreen.inFront && Math.abs(roofRef.y - topScreen.y) > 1e-6
            ? +((1 - topScreen.y) / (1 - roofRef.y)).toFixed(2) : null,
          wormScreen,
          corners,
        };
      }

      let sandShakeActive = false;
      function writeTowerKits(ts = 0) {
        const volcanoKitOn = hasIslandKit();
        if (volcanoKitOn) volcanoKit.buildings(structSlots, structSlotCount, structCutMark, game.seed);
        const skin = sandboxSkin(game.env.theme);
        const cpal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
        const wCap = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
        const capCover = tune && tune.snowCover != null ? tune.snowCover : (wCap.snowCover || 0);
        const capHex = wCap.capColor || null;
        // Sandbox storm/hurricane building interaction: taller towers shudder
        // and lean in HURRICANE / STORM gusts, derived from immutable rest
        // coords so switching weather away snaps every tower back to exact rest.
        const stormShake = game.env.weather === "HURRICANE" ? 1.0 : game.env.weather === "STORM" ? 0.35 : 0;
        const tSec = ts * 0.001;
        let bi = 0, ci = 0, pi = 0, si = 0, wi = 0;
        for (let t = 0; t < towerCount; t++) {
          const tw = towerSlots[t];
          const shrink = 0.3 + 0.7 * tw.taper;
          tmpColor.setRGB(tw.r, tw.g, tw.b);
          if (tw.taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * tw.taper); tmpColor.lerp(matHorizon.color, 1 - tw.taper); }
          dummy.rotation.set(0, tw.yaw, 0);
          dummy.position.set(tw.x - cx, (tw.h * shrink) / 2 - 0.02 + tw.gy, tw.y - cz);   // worm#63: base rides the cell's groundY
          dummy.scale.set(tw.w * shrink, tw.h * shrink, tw.w * shrink);
          dummy.updateMatrix();
          if (cutMark[t]) {
            // hologram ghost: body only, no cap, no window strips
            if (ci < SAND_TOWER_MAX) {
              sandTowerCut.setMatrixAt(ci, dummy.matrix);
              sandTowerCut.setColorAt(ci, tmpColor);
              ci++;
            }
            continue;
          }
          if (bi < SAND_TOWER_MAX) {
            sandTowers.setMatrixAt(bi, dummy.matrix);
            sandTowers.setColorAt(bi, tmpColor);
            bi++;
          }
          // rooftop snow / petal / ember cap
          if (pi < SAND_TOWER_MAX) {
            dummy.position.set(tw.x - cx, tw.h * shrink + 0.035 + tw.gy, tw.y - cz);
            dummy.scale.set(tw.w * 0.94 * shrink, 0.09, tw.w * 0.94 * shrink);
            dummy.updateMatrix();
            sandCaps.setMatrixAt(pi, dummy.matrix);
            if (capHex) tmpColor.set(capHex);
            else tmpColor.copy(sandCapC);
            if (tw.taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * tw.taper); tmpColor.lerp(matHorizon.color, 1 - tw.taper); }
            sandCaps.setColorAt(pi, tmpColor);
            pi++;
          }
          // facade window strips (glow skins only — plain skins keep the
          // same footprint, no neon)
          if (skin.glowProps) {
            for (let j = 0; j < tw.strips && si < SAND_STRIP_MAX; j++) {
              const n2 = hashCell(0x517c19 ^ tw.h2, j, tw.x);
              const frac = 0.3 + (((n2 >>> 8) % 1000) / 1000) * 0.55;
              dummy.position.set(tw.x - cx, tw.h * shrink * frac + tw.gy, tw.y - cz);
              dummy.scale.set(tw.w * shrink + 0.05, 0.11, tw.w * shrink + 0.05);
              dummy.updateMatrix();
              sandStrips.setMatrixAt(si, dummy.matrix);
              sandGlowC.set(((n2 >>> 4) & 1) ? cpal.border : cpal.head);
              sandGlowC.multiplyScalar(0.7 + ((n2 >>> 12) % 100) / 100 * 0.3);
              if (tw.taper < 1) sandGlowC.lerp(matHorizon.color, 1 - tw.taper);
              sandStrips.setColorAt(si, sandGlowC);
              si++;
            }
          }
        }
        // worm#83: generated spec structures — tiered setback kits through the
        const cyberCity = hasCyberCityLife();
        // worm#55: garden kit facades belong to writeGardenKit (torii /
        // lanterns / bamboo / trees are not buildings — the tier writer
        // must not stack them). Gated on theme + arch layer like the rig.
        const gardenKitOn = game.env.theme === "GARDEN" &&
          !!(game.arch && game.arch.garden && game.arch.garden.style === "zen");
        const arcticKitOn = game.env.theme === "ARCTIC" &&
          !!(game.arch && game.arch.arctic && game.arch.arctic.style === "glacier-outpost");
        // issue #301: christmas kit facades belong to writeChristmasKit — the
        // generic tier writer must not paint chalets/stalls/pines as grey city
        // blocks wearing the theme's neon green border (#22c55e).
        const xmasKitOn = game.env.theme === "CHRISTMAS" &&
          !!(game.arch && game.arch.christmas && game.arch.christmas.style === "alpine-market");
        for (let t = 0; t < structSlotCount; t++) {
          const s = structSlots[t];
          if (volcanoKitOn || (gardenKitOn && GARDEN_KIT_FACADES.has(s.facade)) || (xmasKitOn && XMAS_KIT_FACADES.has(s.facade))) continue;
          if (arcticKitOn && ARCTIC_KIT_FACADES.has(s.facade)) continue;
          const isCut = !!structCutMark[t];
          const ccx = s.ax + (s.fw - 1) / 2, ccz = s.ay + (s.fh - 1) / 2;
          const lit = 0.45 + 0.55 * s.taper;
          // worm#106: ledger-damaged structures read dimmer — the body tiers
          const dmg = s.damaged ? 0.62 : 1;
          const zone = cyberCity ? cyberNeighborhood(game.seed, s.ax, s.ay) : null;
          const isYellow = zone === "yellow";
          const isPurple = zone === "purple";
          if (cyberCity) {
            sandStructBody.set(isYellow ? 0x141826 : (s.isLandmark ? 0x1e254d : 0x151d36));
            sandStructEdge.set(isYellow ? 0xf59e0b : isPurple ? 0xa855f7 : (s.isLandmark ? 0x22d3ee : 0xec4899));
          } else {
            sandStructBody.set(s.isLandmark ? cpal.border : cpal.body).multiplyScalar(0.55);
            sandStructEdge.set(s.isLandmark ? cpal.head : cpal.border);
          }
          if (s.facade === "pagoda") {
            // worm#55 five-tier pagoda: dark tile body + vermillion trim
            // (the gold sorin beacon rides below) — temple, not tower.
            sandStructBody.set("#262a33");
            sandStructEdge.set(cpal.border);
          }
          const nT = Math.max(1, s.tiers | 0);
          const segH = s.height / nT;
          const yaw = s.facade === "spire" ? Math.PI / 4 : 0;
          // Per-building storm/hurricane shudder + wind lean (upper tiers sway
          // more than the base; zero when stormShake === 0 or cut away).
          let shX = 0, shZ = 0, leanX = 0, leanZ = 0;
          if (stormShake > 0 && !isCut) {
            const ph = ((s.ax * 73 + s.ay * 151) & 1023) * 0.00614;
            const gust = 0.55 + 0.45 * Math.sin(tSec * 2.1 + ph);
            const hf = Math.min(2.2, 0.65 + s.height * 0.11);
            const amp = stormShake * gust * hf;
            shX = Math.sin(tSec * 29 + ph * 3.1) * 0.055 * amp;
            shZ = Math.cos(tSec * 23 + ph * 2.7) * 0.045 * amp;
            leanX = Math.sin(tSec * 4.5 + ph) * 0.028 * amp;
            leanZ = Math.cos(tSec * 3.8 + ph * 1.4) * 0.022 * amp;
          }
          let topY = s.gy;
          for (let k = 0; k < nT; k++) {
            const h = Math.max(0.18, segH * (0.5 + 0.5 * s.taper));
            const setback = 1 - k * 0.16;   // upper tiers step in — tiered silhouette
            const tierFrac = (k + 0.5) / nT;
            dummy.position.set(ccx - cx + shX * tierFrac, topY + h / 2 - 0.02, ccz - cz + shZ * tierFrac);
            dummy.rotation.set(leanZ * tierFrac, yaw, leanX * tierFrac);
            dummy.scale.set(Math.max(0.1, s.fw * setback * (0.62 + 0.38 * s.taper)), h, Math.max(0.1, s.fh * setback * (0.62 + 0.38 * s.taper)));
            dummy.updateMatrix();
            tmpColor.copy(sandStructBody).multiplyScalar((0.72 + 0.2 * k) * lit * dmg);
            if (k === nT - 1) tmpColor.lerp(sandStructEdge, 0.22 * lit);   // crown tier catches the neon edge
            if (isCut) {
              // hologram ghost: body tiers only, no beacon/windows (pure hologram).
              if (ci < SAND_TOWER_MAX) {
                sandTowerCut.setMatrixAt(ci, dummy.matrix);
                sandTowerCut.setColorAt(ci, tmpColor);
                ci++;
              }
            } else if (bi < SAND_TOWER_MAX) {
              sandTowers.setMatrixAt(bi, dummy.matrix);
              sandTowers.setColorAt(bi, tmpColor);
              bi++;
            }
            // worm#55: pagoda eaves — a dark tile overhang per tier plus a
            if (s.facade === "pagoda" && !isCut) {
              const tW = Math.max(0.1, s.fw * setback * (0.62 + 0.38 * s.taper));
              const tD = Math.max(0.1, s.fh * setback * (0.62 + 0.38 * s.taper));
              if (pi < SAND_TOWER_MAX) {
                dummy.position.set(ccx - cx + shX * tierFrac, topY + h + 0.025, ccz - cz + shZ * tierFrac);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(tW * 1.30, 0.09, tD * 1.30);
                dummy.updateMatrix();
                sandCaps.setMatrixAt(pi, dummy.matrix);
                tmpColor.set("#181b21").multiplyScalar(lit);
                if (s.taper < 1) { tmpColor.multiplyScalar(0.35 + 0.65 * s.taper); tmpColor.lerp(matHorizon.color, 1 - s.taper); }
                sandCaps.setColorAt(pi, tmpColor);
                pi++;
              }
              if (si < SAND_STRIP_MAX) {
                dummy.position.set(ccx - cx + shX * tierFrac, topY + h - 0.02, ccz - cz + shZ * tierFrac);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(tW * 1.44, 0.05, tD * 1.44);
                dummy.updateMatrix();
                sandStrips.setMatrixAt(si, dummy.matrix);
                sandGlowC.copy(sandStructEdge).multiplyScalar(0.7 + 0.3 * s.taper);
                sandStrips.setColorAt(si, sandGlowC);
                si++;
              }
            }
            topY += h;
          }
          // Weather + World Mutation Ledger rooftop blanket on generated Sandbox
          const slotCoat = !isCut && game.ledger ? game.ledger.coatAt(game.seed, game.arch, s.ax, s.ay) : null;
          const coatDepth = slotCoat ? slotCoat.depth : 0;
          const effectiveCover = Math.max(capCover, coatDepth);
          if (!isCut && effectiveCover > 0.04 && pi < SAND_TOWER_MAX) {
            const topSetback = 1 - (nT - 1) * 0.16;
            const capH = 0.06 + effectiveCover * 0.12;
            dummy.position.set(ccx - cx + shX, topY + capH * 0.5 - 0.01, ccz - cz + shZ);
            dummy.rotation.set(leanZ, yaw, leanX);
            dummy.scale.set(
              Math.max(0.12, s.fw * topSetback * (0.62 + 0.38 * s.taper) * 0.96),
              capH,
              Math.max(0.12, s.fh * topSetback * (0.62 + 0.38 * s.taper) * 0.96));
            dummy.updateMatrix();
            sandCaps.setMatrixAt(pi, dummy.matrix);
            const coatTint = slotCoat && coatDepth >= capCover ? coatTints[COAT_CODE[slotCoat.surface]] : null;
            if (coatTint) tmpColor.copy(coatTint);
            else if (capHex) tmpColor.set(capHex);
            else tmpColor.set("#eef6ff");
            if (s.taper < 1) { tmpColor.multiplyScalar(0.4 + 0.6 * s.taper); tmpColor.lerp(matHorizon.color, 1 - s.taper); }
            sandCaps.setColorAt(pi, tmpColor);
            pi++;
          }
          // worm#86: neon facade bands on generated structures — skipped while
          // cut away so the hologram stays clean.
          if (skin.glowProps && !isCut && s.facade !== "grid" && s.facade !== "plain") {
            const nB = Math.min(4, 1 + Math.floor(s.height / 3));
            const bandSeed = (s.ax * 131 + s.ay * 17) | 0;
            const bw = Math.max(0.12, s.fw * (0.62 + 0.38 * s.taper)) + 0.06;
            const bh = Math.max(0.12, s.fh * (0.62 + 0.38 * s.taper)) + 0.06;
            for (let b = 0; b < nB && si < SAND_STRIP_MAX; b++) {
              const n2 = hashCell(bandSeed, b, 0x86);
              const frac = 0.28 + (((n2 >>> 8) % 1000) / 1000) * 0.5;
              dummy.position.set(ccx - cx, s.gy + s.height * frac, ccz - cz);
              dummy.rotation.set(0, yaw, 0);
              dummy.scale.set(bw, 0.11, bh);
              dummy.updateMatrix();
              sandStrips.setMatrixAt(si, dummy.matrix);
              if (cyberCity) {
                sandGlowC.set(isYellow ? (((n2 >>> 4) & 1) ? 0xf59e0b : 0x22d3ee)
                  : isPurple ? (((n2 >>> 4) & 1) ? 0xa855f7 : 0xec4899)
                  : (((n2 >>> 4) & 1) ? 0xec4899 : 0x22d3ee));
              } else {
                sandGlowC.set(((n2 >>> 4) & 1) ? cpal.border : cpal.head);
              }
              sandGlowC.multiplyScalar(0.7 + ((n2 >>> 12) % 100) / 100 * 0.3);
              if (s.taper < 1) sandGlowC.lerp(matHorizon.color, 1 - s.taper);
              sandStrips.setColorAt(si, sandGlowC);
              si++;
            }
          }
          // Lit window grids on "grid"-facade towers. In CYBER cityLife,
          // mainly cyan/magenta with occasional purple (near Torii / sight
          // pockets) and warm yellow (rougher pockets) sprinklings.
          if (skin.glowProps && !isCut && s.facade === "grid") {
            const wSeed = (s.ax * 977 + s.ay * 131) | 0;
            const baseDens = isYellow ? 0.25 : 0.32;
            const density = baseDens + ((hashCell(wSeed, 5, 0x88) >>> 3) % 1000) / 1000 * 0.45;
            const winPal = cyberCity ? (isYellow ? WIN_COL_YELLOW : isPurple ? WIN_COL_PURPLE : WIN_COL_CYBER) : null;
            const baseWinCol = winPal
              ? winPal[(hashCell(wSeed, 9, 0x89) >>> 5) % winPal.length]
              : [cpal.head, cpal.border, cpal.food][(hashCell(wSeed, 9, 0x89) >>> 5) % 3];
            let wy = s.gy;
            for (let k = 0; k < nT; k++) {
              const h = Math.max(0.18, segH * (0.5 + 0.5 * s.taper));
              const setback = 1 - k * 0.16;
              const wk = s.fw * setback * (0.62 + 0.38 * s.taper);
              const dk = s.fh * setback * (0.62 + 0.38 * s.taper);
              const rows = Math.max(1, Math.round(h / 0.62));
              const wh = Math.min(0.3, h / rows * 0.62);
              for (let f = 0; f < 4; f++) {
                const faceW = f < 2 ? dk : wk;
                const cols = Math.max(1, Math.round(faceW / 0.62));
                const wl = Math.min(0.26, faceW / cols * 0.6);
                for (let r = 0; r < rows; r++) {
                  const y = wy + (r + 0.5) * h / rows;
                  for (let c = 0; c < cols; c++) {
                    if (wi >= SAND_WINDOW_MAX) break;
                    const n = hashCell(wSeed, k * 1301 + f * 271 + r * 37 + c * 11, 0x8a);
                    if (((n >>> 3) % 1000) / 1000 > density) continue;
                    const t = (c + 0.5) / cols - 0.5;
                    let px, pz;
                    if (f === 0) { px = ccx - cx + wk / 2 + 0.05; pz = ccz - cz + dk * t; }
                    else if (f === 1) { px = ccx - cx - wk / 2 - 0.05; pz = ccz - cz + dk * t; }
                    else if (f === 2) { px = ccx - cx + wk * t; pz = ccz - cz + dk / 2 + 0.05; }
                    else { px = ccx - cx + wk * t; pz = ccz - cz - dk / 2 - 0.05; }
                    dummy.position.set(px, y, pz);
                    dummy.rotation.set(0, 0, 0);
                    if (f < 2) dummy.scale.set(0.06, wh, wl);
                    else dummy.scale.set(wl, wh, 0.06);
                    dummy.updateMatrix();
                    sandWindows.setMatrixAt(wi, dummy.matrix);
                    // Per-window color variation within the neighborhood palette
                    const wc = winPal && ((n >>> 18) % 4 === 0)
                      ? winPal[(n >>> 20) % winPal.length]
                      : baseWinCol;
                    sandWinC.set(wc);
                    sandWinC.multiplyScalar(0.72 + ((n >>> 13) % 100) / 100 * 0.28);
                    if (s.taper < 1) sandWinC.lerp(matHorizon.color, 1 - s.taper);
                    sandWindows.setColorAt(wi, sandWinC);
                    wi++;
                  }
                }
              }
              wy += h;
            }
          }
          if (s.beacon && !isCut && !s.damaged && si < SAND_STRIP_MAX) {
            // worm#55: the pagoda's beacon is the gold sorin — a tall spire
            // crowned with the hōju (jewel orb), unlit so it glows against the
            // night garden. Other themes keep the generic neon beacon tip.
            if (s.facade === "pagoda") {
              dummy.position.set(ccx - cx, topY + 0.7, ccz - cz);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(0.16, 1.4, 0.16);
              dummy.updateMatrix();
              sandStrips.setMatrixAt(si, dummy.matrix);
              sandGlowC.set(0xf5c542);
              sandStrips.setColorAt(si, sandGlowC);
              si++;
              if (si < SAND_STRIP_MAX) {
                dummy.position.set(ccx - cx, topY + 1.5, ccz - cz);
                dummy.scale.set(0.26, 0.26, 0.26);
                dummy.updateMatrix();
                sandStrips.setMatrixAt(si, dummy.matrix);
                sandGlowC.set(0xfde68a);
                sandStrips.setColorAt(si, sandGlowC);
                si++;
              }
            } else {
              dummy.position.set(ccx - cx, topY + 0.35, ccz - cz);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(0.16, 0.7, 0.16);
              dummy.updateMatrix();
              sandStrips.setMatrixAt(si, dummy.matrix);
              sandGlowC.set(cyberCity && isYellow ? 0xf59e0b : cpal.head);
              sandStrips.setColorAt(si, sandGlowC);
              si++;
            }
          }
          // CYBER-only Tokyo skyline details (strictly gated on cyberCity so
          if (cyberCity && !isCut && !s.isLandmark && s.height >= 8 &&
              bi < SAND_TOWER_MAX && si < SAND_STRIP_MAX) {
            const aSeed = (s.ax * 313 + s.ay * 57) | 0;
            const mastH = 0.5 + ((hashCell(aSeed, 3, 0x8c) >>> 7) % 100) / 100 * 1.2;
            dummy.position.set(ccx - cx, topY + mastH / 2, ccz - cz);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(0.07, mastH, 0.07);
            dummy.updateMatrix();
            sandTowers.setMatrixAt(bi, dummy.matrix);
            tmpColor.set(cpal.border).multiplyScalar(0.5);
            sandTowers.setColorAt(bi, tmpColor);
            bi++;
            dummy.position.set(ccx - cx, topY + mastH + 0.07, ccz - cz);
            dummy.scale.set(0.13, 0.13, 0.13);
            dummy.updateMatrix();
            sandStrips.setMatrixAt(si, dummy.matrix);
            sandGlowC.set(isYellow ? 0xf59e0b : isPurple ? 0xa855f7 : (((hashCell(aSeed, 7, 0x8d) >>> 2) & 1) ? 0x22d3ee : 0xec4899));
            sandStrips.setColorAt(si, sandGlowC);
            si++;
          }
          // Shinjuku vertical blade signs (CYBER-only)
          if (cyberCity && !isCut && si < SAND_STRIP_MAX - 8 &&
              (s.facade === "grid" || s.facade === "strips")) {
            const sgSeed = (s.ax * 211 + s.ay * 73) | 0;
            if (((hashCell(sgSeed, 11, 0x8e) >>> 4) % 1000) < 380) {
              const face = (hashCell(sgSeed, 13, 0x8f) >>> 6) % 4;
              const nBlades = 2 + ((hashCell(sgSeed, 17, 0x90) >>> 8) % 3);
              const signCols = isYellow ? [0xf59e0b, 0x22d3ee, 0xec4899]
                : isPurple ? [0xa855f7, 0x22d3ee, 0xec4899]
                : [0x22d3ee, 0xec4899, 0x6366f1];
              const baseY = s.gy + 0.7 + ((hashCell(sgSeed, 19, 0x91) >>> 10) % 100) / 100 * Math.max(0.4, s.height * 0.35);
              const halfW = s.fw * (0.62 + 0.38 * s.taper) / 2;
              const halfD = s.fh * (0.62 + 0.38 * s.taper) / 2;
              const lat = ((hashCell(sgSeed, 23, 0x92) >>> 12) % 1000) / 1000 - 0.5;
              const depth = 0.46, thin = 0.14;
              for (let k = 0; k < nBlades && si < SAND_STRIP_MAX - 2; k++) {
                const py = baseY + k * 0.5;
                const col = signCols[(k + (sgSeed & 3)) % 3];
                let px, pz, sx, sz;
                if (face === 0) { px = ccx - cx + halfW + depth / 2; pz = ccz - cz + lat * halfD; sx = depth; sz = thin; }
                else if (face === 1) { px = ccx - cx - halfW - depth / 2; pz = ccz - cz + lat * halfD; sx = depth; sz = thin; }
                else if (face === 2) { px = ccx - cx + lat * halfW; pz = ccz - cz + halfD + depth / 2; sx = thin; sz = depth; }
                else { px = ccx - cx + lat * halfW; pz = ccz - cz - halfD - depth / 2; sx = thin; sz = depth; }
                dummy.position.set(px, py, pz);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(sx, 0.42, sz);
                dummy.updateMatrix();
                sandStrips.setMatrixAt(si, dummy.matrix);
                sandGlowC.set(col);
                sandStrips.setColorAt(si, sandGlowC);
                si++;
                if ((k + sgSeed) % 3 === 0 && si < SAND_STRIP_MAX) {
                  let gx = px, gz = pz;
                  if (face === 0) gx += depth / 2 + 0.03;
                  else if (face === 1) gx -= depth / 2 + 0.03;
                  else if (face === 2) gz += depth / 2 + 0.03;
                  else gz -= depth / 2 + 0.03;
                  dummy.position.set(gx, py, gz);
                  dummy.scale.set(face < 2 ? 0.06 : 0.16, 0.2, face < 2 ? 0.16 : 0.06);
                  dummy.updateMatrix();
                  sandStrips.setMatrixAt(si, dummy.matrix);
                  sandGlowC.set("#f8fafc");
                  sandStrips.setColorAt(si, sandGlowC);
                  si++;
                }
              }
            }
          }
          // Rooftop holo-signs + street-level storefront awnings (CYBER-only)
          if (cyberCity && !isCut && si < SAND_STRIP_MAX - 2 && s.height < 3.6) {
            const rSeed = (s.ax * 149 + s.ay * 83) | 0;
            if (((hashCell(rSeed, 29, 0x93) >>> 5) % 1000) < 420) {
              const cols = isYellow ? [0xf59e0b, 0x22d3ee, 0xec4899]
                : isPurple ? [0xa855f7, 0x22d3ee, 0xec4899]
                : [0x22d3ee, 0xec4899, 0x6366f1];
              const col = cols[(hashCell(rSeed, 31, 0x94) >>> 7) % 3];
              const sw = Math.max(0.4, s.fw * (0.62 + 0.38 * s.taper)) * 0.6;
              dummy.position.set(ccx - cx, topY + 0.34, ccz - cz);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(sw, 0.46, 0.12);
              dummy.updateMatrix();
              sandStrips.setMatrixAt(si, dummy.matrix);
              sandGlowC.set(col);
              sandStrips.setColorAt(si, sandGlowC);
              si++;
            }
            // Street-level glowing storefront sign/awning on low-rise shops
            if (si < SAND_STRIP_MAX - 1 && ((hashCell(rSeed, 41, 0x95) >>> 3) % 100) < 55) {
              const halfD = s.fh * (0.62 + 0.38 * s.taper) / 2;
              const side = ((rSeed >>> 2) & 1) ? 1 : -1;
              dummy.position.set(ccx - cx, s.gy + 0.52, ccz - cz + side * (halfD + 0.08));
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(Math.max(0.5, s.fw * 0.55), 0.18, 0.12);
              dummy.updateMatrix();
              sandStrips.setMatrixAt(si, dummy.matrix);
              sandGlowC.set(isYellow ? 0xf59e0b : isPurple ? 0xa855f7 : (((rSeed >>> 4) & 1) ? 0x22d3ee : 0xec4899));
              sandStrips.setColorAt(si, sandGlowC);
              si++;
            }
          }
        }
        // Overhead cables (CYBER-only): thin spans strung between nearby tall
        // towers — skipped while either endpoint is cut away; zero-alloc buffer.
        let ai = 0;
        if (cyberCity) {
          let tallN = 0;
          for (let t = 0; t < structSlotCount && tallN < 64; t++) {
            const s = structSlots[t];
            if (structCutMark[t] || s.height < 6) continue;
            tallIdxBuf[tallN++] = t;
          }
          for (let i = 0; i < tallN && ai < SAND_CABLE_MAX - 1; i++) {
            const sa = structSlots[tallIdxBuf[i]];
            const axc = sa.ax + (sa.fw - 1) / 2 - cx, azc = sa.ay + (sa.fh - 1) / 2 - cz;
            for (let j = i + 1; j < tallN && ai < SAND_CABLE_MAX - 1; j++) {
              const sb = structSlots[tallIdxBuf[j]];
              const bxc = sb.ax + (sb.fw - 1) / 2 - cx, bzc = sb.ay + (sb.fh - 1) / 2 - cz;
              const dx = bxc - axc, dz = bzc - azc;
              const dist = Math.sqrt(dx * dx + dz * dz);
              if (dist < 4 || dist > 15) continue;
              const pairSeed = (sa.ax * 131 + sa.ay * 197 + sb.ax * 211 + sb.ay * 89) | 0;
              if ((hashCell(pairSeed, 37, 0xcab) >>> 5) % 100 >= 30) continue;
              const attachY = sa.gy + Math.min(sa.height, sb.height) * 0.72;
              dummy.position.set((axc + bxc) / 2, attachY, (azc + bzc) / 2);
              dummy.rotation.set(0, Math.atan2(-dz, dx), 0);
              dummy.scale.set(dist, 0.07, 0.07);
              dummy.updateMatrix();
              sandCables.setMatrixAt(ai, dummy.matrix);
              ai++;
            }
          }
        }
        sandCables.count = ai;
        sandCables.instanceMatrix.needsUpdate = true;
        sandTowers.count = bi;
        sandTowerCut.count = ci;
        sandCaps.count = pi;
        sandStrips.count = si;
        sandWindows.count = wi;
        sandTowers.instanceMatrix.needsUpdate = true;
        if (sandTowers.instanceColor) sandTowers.instanceColor.needsUpdate = true;
        sandTowerCut.instanceMatrix.needsUpdate = true;
        if (sandTowerCut.instanceColor) sandTowerCut.instanceColor.needsUpdate = true;
        sandCaps.instanceMatrix.needsUpdate = true;
        if (sandCaps.instanceColor) sandCaps.instanceColor.needsUpdate = true;
        sandStrips.instanceMatrix.needsUpdate = true;
        if (sandStrips.instanceColor) sandStrips.instanceColor.needsUpdate = true;
        sandWindows.instanceMatrix.needsUpdate = true;
        if (sandWindows.instanceColor) sandWindows.instanceColor.needsUpdate = true;
      }

      // worm#55: the static Zen-garden kit — torii gates, ishidoro stone
      function writeGardenKit() {
        const gardenKitOn = game.env.theme === "GARDEN" &&
          !!(game.arch && game.arch.garden && game.arch.garden.style === "zen");
        const arcticKitOn = game.env.theme === "ARCTIC" &&
          !!(game.arch && game.arch.arctic && game.arch.arctic.style === "glacier-outpost");
        if (!gardenKitOn && !arcticKitOn) {
          sandGarden.count = 0;
          sandGardenGlow.count = 0;
          return;
        }
        // issue #256: ARCTIC polar outpost kit — stilted timber cabins, ice
        // prism arches, striped radio masts, stepped glacial ridges, and the
        // lift-station / ridge-observatory landmarks.
        if (arcticKitOn) {
          let agi = 0, aggi = 0;
          const ap = (px, py, pz, sx, sy, sz, col, yaw, tp) => {
            if (agi >= SAND_GARDEN_MAX) return;
            dummy.position.set(px, py, pz); dummy.rotation.set(0, yaw || 0, 0);
            dummy.scale.set(sx, sy, sz); dummy.updateMatrix();
            sandGarden.setMatrixAt(agi, dummy.matrix);
            sandGardenC.set(col).multiplyScalar(0.5 + 0.5 * tp);
            if (tp < 1) { sandGardenC.multiplyScalar(0.35 + 0.65 * tp); sandGardenC.lerp(matHorizon.color, 1 - tp); }
            sandGarden.setColorAt(agi, sandGardenC); agi++;
          };
          const agl = (px, py, pz, sx, sy, sz, col, tp) => {
            if (aggi >= SAND_GARDEN_GLOW_MAX) return;
            dummy.position.set(px, py, pz); dummy.rotation.set(0, 0, 0);
            dummy.scale.set(sx, sy, sz); dummy.updateMatrix();
            sandGardenGlow.setMatrixAt(aggi, dummy.matrix);
            sandGardenC.set(col).multiplyScalar(0.55 + 0.45 * tp);
            if (tp < 1) sandGardenC.lerp(matHorizon.color, 1 - tp);
            sandGardenGlow.setColorAt(aggi, sandGardenC); aggi++;
          };
          for (let t = 0; t < structSlotCount; t++) {
            const s = structSlots[t];
            if (!ARCTIC_KIT_FACADES.has(s.facade)) continue;
            const X = s.ax + (s.fw - 1) / 2 - cx, Z = s.ay + (s.fh - 1) / 2 - cz;
            const W = s.fw * 0.9, D = s.fh * 0.9, H = s.height, G = s.gy, tp = s.taper;
            if (s.facade === "stilt-cabin") {
              for (const sx of [-1, 1]) for (const sz of [-1, 1])
                ap(X + sx * W * 0.34, G + H * 0.18, Z + sz * D * 0.34, 0.14, H * 0.36, 0.14, "#5b4636", 0, tp);
              ap(X, G + H * 0.38, Z, W * 0.94, 0.14, D * 0.94, "#6d5540", 0, tp);
              ap(X, G + H * 0.64, Z, W * 0.78, H * 0.4, D * 0.78, "#8a6a4a", 0, tp);
              ap(X, G + H * 0.88, Z, W * 1.04, 0.16, D * 1.04, "#e6eef4", 0, tp);
              ap(X, G + H * 0.98, Z, W * 0.72, 0.14, D * 0.72, "#f4f9fc", 0, tp);
              agl(X + W * 0.22, G + H * 0.68, Z + D * 0.405, W * 0.28, H * 0.2, 0.06, "#ffc46b", tp);
              ap(X + W * 0.3, G + H * 1.03, Z - D * 0.2, 0.12, 0.34, 0.12, "#4a3a2e", 0, tp);
            } else if (s.facade === "prism-arch") {
              const longX = s.fw >= s.fh;
              const span = longX ? W : D;
              for (const side of [-1, 1]) {
                const ox = longX ? side * span * 0.36 : 0, oz = longX ? 0 : side * span * 0.36;
                ap(X + ox, G + H * 0.5, Z + oz, longX ? 0.34 : D * 0.8, H, longX ? W * 0.25 : 0.34, "#7fd8ee", 0, tp);
                ap(X + ox, G + H * 0.18, Z + oz, longX ? 0.42 : D * 0.92, H * 0.22, longX ? W * 0.32 : 0.42, "#d8f3fb", 0, tp);
              }
              ap(X, G + H * 0.96, Z, longX ? span * 0.9 : 0.5, 0.22, longX ? 0.5 : span * 0.9, "#b9e8f5", 0, tp);
              agl(X, G + H * 0.98, Z, longX ? span * 0.5 : 0.16, 0.08, longX ? 0.16 : span * 0.5, "#a5f3fc", tp);
            } else if (s.facade === "radio-mast") {
              ap(X, G + 0.16, Z, W * 0.7, 0.32, D * 0.7, "#49525c", 0, tp);
              const segs = 6;
              for (let k = 0; k < segs; k++) {
                const sh = H * 0.12, sw = 0.42 - k * 0.045;
                ap(X, G + 0.32 + sh * (k + 0.5), Z, sw, sh, sw, k % 2 ? "#e03b2f" : "#e8eef2", 0, tp);
              }
              ap(X, G + H * 0.45, Z, 0.9, 0.08, 0.08, "#aeb8c2", 0, tp);
              ap(X, G + H * 0.68, Z, 0.66, 0.08, 0.08, "#aeb8c2", 0, tp);
              agl(X, G + H - 0.12, Z, 0.22, 0.22, 0.22, "#ff4d3d", tp);
            } else if (s.facade === "glacial-ridge") {
              ap(X, G + H * 0.16, Z, W, H * 0.32, D, "#cfe7f2", 0, tp);
              ap(X, G + H * 0.42, Z, W * 0.82, H * 0.26, D * 0.82, "#e3f1f7", 0, tp);
              ap(X, G + H * 0.66, Z, W * 0.58, H * 0.24, D * 0.58, "#f3fafc", 0, tp);
              ap(X, G + H * 0.84, Z, W * 0.34, H * 0.18, D * 0.34, "#ffffff", 0, tp);
            } else if (s.facade === "observatory") {
              ap(X, G + H * 0.14, Z, W, H * 0.28, D, "#5b6672", 0, tp);
              ap(X, G + H * 0.44, Z, W * 0.78, H * 0.34, D * 0.78, "#8b98a5", 0, tp);
              ap(X, G + H * 0.68, Z, W * 0.86, H * 0.14, D * 0.86, "#e8f1f6", 0, tp);
              ap(X, G + H * 0.8, Z, W * 0.6, H * 0.14, D * 0.6, "#f5fafc", 0, tp);
              ap(X, G + H * 0.88, Z, W * 0.32, H * 0.1, D * 0.32, "#ffffff", 0, tp);
              agl(X, G + H * 0.56, Z + D * 0.395, 0.18, H * 0.16, 0.06, "#ffd27a", tp);
              agl(X + W * 0.15, G + H * 0.96, Z, 0.14, 0.14, 0.14, "#7dd3fc", tp);
            } else if (s.facade === "lift-station") {
              for (const sx of [-1, 1]) for (const sz of [-1, 1])
                ap(X + sx * W * 0.38, G + H * 0.16, Z + sz * D * 0.38, 0.16, H * 0.32, 0.16, "#4b5560", 0, tp);
              ap(X, G + H * 0.32, Z, W * 1.02, 0.16, D * 1.02, "#5f6b77", 0, tp);
              ap(X, G + H * 0.58, Z, W * 0.72, H * 0.36, D * 0.72, "#8a6a4a", 0, tp);
              ap(X, G + H * 0.82, Z, W * 0.95, 0.16, D * 0.95, "#dfe9ef", 0, tp);
              const mx = X + W * 0.3, mz = Z - D * 0.3;
              ap(mx, G + H * 0.55, mz, 0.16, H * 1.1, 0.16, "#46515c", 0, tp);
              ap(mx, G + H * 1.12, mz, 0.5, 0.14, 0.5, "#aeb8c2", 0, tp);
              agl(X, G + H * 0.66, Z + D * 0.365, W * 0.3, H * 0.16, 0.06, "#ffd27a", tp);
            }
          }
          sandGarden.count = agi;
          sandGarden.instanceMatrix.needsUpdate = true;
          if (sandGarden.instanceColor) sandGarden.instanceColor.needsUpdate = true;
          sandGardenGlow.count = aggi;
          sandGardenGlow.instanceMatrix.needsUpdate = true;
          if (sandGardenGlow.instanceColor) sandGardenGlow.instanceColor.needsUpdate = true;
          return;
        }
        const cpal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
        let gi = 0, ggli = 0;
        const put = (px, py, pz, sx, sy, sz, col, yaw, taper) => {
          if (gi >= SAND_GARDEN_MAX) return;
          dummy.position.set(px, py, pz);
          dummy.rotation.set(0, yaw || 0, 0);
          dummy.scale.set(sx, sy, sz);
          dummy.updateMatrix();
          sandGarden.setMatrixAt(gi, dummy.matrix);
          sandGardenC.set(col).multiplyScalar(0.45 + 0.55 * taper);
          if (taper < 1) { sandGardenC.multiplyScalar(0.35 + 0.65 * taper); sandGardenC.lerp(matHorizon.color, 1 - taper); }
          sandGarden.setColorAt(gi, sandGardenC);
          gi++;
        };
        const putGlow = (px, py, pz, sx, sy, sz, col, taper) => {
          if (ggli >= SAND_GARDEN_GLOW_MAX) return;
          dummy.position.set(px, py, pz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(sx, sy, sz);
          dummy.updateMatrix();
          sandGardenGlow.setMatrixAt(ggli, dummy.matrix);
          sandGardenC.set(col).multiplyScalar(0.5 + 0.5 * taper);
          if (taper < 1) sandGardenC.lerp(matHorizon.color, 1 - taper);
          sandGardenGlow.setColorAt(ggli, sandGardenC);
          ggli++;
        };
        for (let t = 0; t < structSlotCount; t++) {
          const s = structSlots[t];
          const ccx = s.ax + (s.fw - 1) / 2 - cx, ccz = s.ay + (s.fh - 1) / 2 - cz;
          const tp = s.taper;
          const hs = hashCell(game.seed ^ 0x71a3c9, s.ax, s.ay);
          if (s.facade === "pagoda") {
            if (gardenAnchors.pagodas.n < gardenAnchors.pagodas.length) {
              const a = gardenAnchors.pagodas[gardenAnchors.pagodas.n++];
              a.x = ccx; a.z = ccz; a.gy = s.gy; a.fw = s.fw; a.fh = s.fh;
              a.h = s.height; a.taper = tp;
            }
            continue;
          }
          if (s.facade === "teahouse") {
            // Detailed traditional Japanese house / teahouse (minka/chashitsu):
            // ishigaki stone base, cedar engawa veranda, glowing shoji screens,
            // timber mullions, hanging lantern, and 4-step kawara tiled roof.
            const W = s.fw * 0.94, D = s.fh * 0.94, H = s.height;
            const wallH = H * 0.56;
            put(ccx, s.gy + 0.12, ccz, W + 0.30, 0.24, D + 0.30, "#58625c", 0, tp);
            put(ccx, s.gy + 0.28, ccz, W + 0.46, 0.09, D + 0.46, "#8b5e3c", 0, tp);
            put(ccx, s.gy + 0.32 + wallH / 2, ccz, W * 0.84, wallH, D * 0.84, "#dcd3be", 0, tp);
            putGlow(ccx, s.gy + 0.32 + wallH * 0.52, ccz, W * 0.87, wallH * 0.62, D * 0.56, "#ffd58a", tp);
            putGlow(ccx, s.gy + 0.32 + wallH * 0.52, ccz, W * 0.56, wallH * 0.62, D * 0.87, "#ffd58a", tp);
            for (const sx of [-1, 1]) {
              for (const sz of [-1, 1]) {
                put(ccx + sx * W * 0.43, s.gy + 0.32 + wallH / 2, ccz + sz * D * 0.43, 0.12, wallH, 0.12, "#3d2b1f", 0, tp);
              }
            }
            // Hanging porch chochin lantern
            putGlow(ccx, s.gy + 0.32 + wallH - 0.18, ccz + D * 0.54, 0.15, 0.22, 0.15, "#ff9d3c", tp);
            const rBase = s.gy + 0.32 + wallH;
            put(ccx, rBase + 0.10, ccz, W + 0.80, 0.16, D + 0.80, "#242a32", 0, tp);
            put(ccx, rBase + 0.28, ccz, W + 0.36, 0.20, D + 0.36, "#2c333d", 0, tp);
            put(ccx, rBase + 0.48, ccz, W * 0.82, 0.20, D * 0.82, "#242a32", 0, tp);
            put(ccx, rBase + 0.68, ccz, W * 0.48, 0.18, D * 0.48, "#343c47", 0, tp);
            const alongX = W >= D;
            put(ccx, rBase + 0.82, ccz, alongX ? W * 0.86 : 0.18, 0.12, alongX ? 0.18 : D * 0.86, "#181d24", 0, tp);
            continue;
          }
          if (s.facade === "wall") {
            const axis = s.fw >= s.fh ? 0 : 1;
            const span = axis === 0 ? s.fw : s.fh;
            const H = s.height;
            put(ccx, s.gy + 0.14, ccz, axis === 0 ? span * 0.98 : 0.36, 0.28, axis === 0 ? 0.36 : span * 0.98, "#58625c", 0, tp);
            if (span >= 3 && (hs & 1)) {
              // Detailed kabukimon garden gate with timber posts & tiled gate roof
              const off = span * 0.34;
              for (const sgn of [-1, 1]) {
                put(ccx + (axis === 0 ? sgn * off : 0), s.gy + 0.28 + H * 0.40,
                  ccz + (axis === 1 ? sgn * off : 0),
                  axis === 0 ? span * 0.28 : 0.24, H * 0.80, axis === 0 ? 0.24 : span * 0.28, "#d8cfba", 0, tp);
                put(ccx + (axis === 0 ? sgn * 0.44 : 0), s.gy + H * 0.64,
                  ccz + (axis === 1 ? sgn * 0.44 : 0), 0.18, H * 1.28, 0.18, "#4a3222", 0, tp);
              }
              put(ccx, s.gy + H * 1.18, ccz, axis === 0 ? 1.45 : 0.42, 0.14, axis === 0 ? 0.42 : 1.45, "#5c3d28", 0, tp);
              put(ccx, s.gy + H * 1.32, ccz, axis === 0 ? 1.75 : 0.64, 0.16, axis === 0 ? 0.64 : 1.75, "#232930", 0, tp);
            } else {
              put(ccx, s.gy + 0.28 + H * 0.38, ccz,
                axis === 0 ? span * 0.96 : 0.24, H * 0.76, axis === 0 ? 0.24 : span * 0.96, "#d8cfba", 0, tp);
              put(ccx, s.gy + 0.28 + H * 0.80, ccz,
                axis === 0 ? span * 1.06 : 0.44, 0.16, axis === 0 ? 0.44 : span * 1.06, "#242a32", 0, tp);
            }
            continue;
          }
          if (s.facade === "torii") {
            const H = s.height;
            const axis = s.fw >= s.fh ? 0 : 1;
            const span = axis === 0 ? s.fw : s.fh;
            const off = span / 2 - 0.1;
            const verm = cpal.border;
            for (const sgn of [-1, 1]) {
              const px = ccx + (axis === 0 ? sgn * off : 0);
              const pz = ccz + (axis === 1 ? sgn * off : 0);
              put(px, s.gy + 0.13, pz, 0.30, 0.26, 0.30, "#4c5650", 0, tp);
              put(px, s.gy + H / 2 + 0.06, pz, 0.18, H - 0.12, 0.18, verm, 0, tp);
            }
            put(ccx, s.gy + H * 0.68, ccz,
              axis === 0 ? span + 0.26 : 0.14, 0.10, axis === 0 ? 0.14 : span + 0.26, verm, 0, tp);
            put(ccx, s.gy + H - 0.02, ccz,
              axis === 0 ? span + 0.34 : 0.20, 0.09, axis === 0 ? 0.20 : span + 0.34, "#b83226", 0, tp);
            put(ccx, s.gy + H + 0.08, ccz,
              axis === 0 ? span + 0.52 : 0.28, 0.12, axis === 0 ? 0.28 : span + 0.52, "#22272f", 0, tp);
            for (const sgn of [-1, 1]) {
              put(ccx + (axis === 0 ? sgn * (span * 0.5 + 0.26) : 0), s.gy + H + 0.15,
                ccz + (axis === 1 ? sgn * (span * 0.5 + 0.26) : 0),
                0.18, 0.09, 0.28, "#22272f", 0, tp);
            }
            put(ccx, s.gy + H * 0.83, ccz,
              axis === 0 ? 0.20 : 0.14, H * 0.26, axis === 0 ? 0.14 : 0.20, "#2a241d", 0, tp);
            if (gardenAnchors.torii.n < gardenAnchors.torii.length) {
              const a = gardenAnchors.torii[gardenAnchors.torii.n++];
              a.x = ccx; a.z = ccz; a.gy = s.gy; a.axis = axis; a.span = span;
              a.beamY = s.gy + H + 0.14;
              a.phase = ((hs >>> 8) % 1000) / 1000;
            }
            continue;
          }
          if (s.facade === "lantern") {
            const H = s.height;
            const stone = cpal.rock;
            const postH = Math.max(0.22, H * 0.38);
            const platY = s.gy + 0.14 + postH;
            put(ccx, s.gy + 0.07, ccz, 0.56, 0.14, 0.56, "#5c6860", 0, tp);
            put(ccx, s.gy + 0.14 + postH / 2, ccz, 0.18, postH, 0.18, stone, 0, tp);
            put(ccx, platY + 0.04, ccz, 0.48, 0.08, 0.48, "#66736b", 0, tp);
            const fireY = platY + 0.08 + H * 0.11;
            for (const sx of [-0.12, 0.12]) {
              for (const sz of [-0.12, 0.12]) {
                put(ccx + sx, fireY, ccz + sz, 0.055, H * 0.22, 0.055, "#5c6860", 0, tp);
              }
            }
            const kasaY = platY + 0.08 + H * 0.22 + 0.05;
            put(ccx, kasaY, ccz, 0.58, 0.10, 0.58, "#4f5c54", 0, tp);
            put(ccx, kasaY + 0.08, ccz, 0.36, 0.07, 0.36, "#5d6a63", 0, tp);
            put(ccx, kasaY + 0.15, ccz, 0.12, 0.12, 0.12, "#9aa69e", 0, tp);
            if (gardenAnchors.lanterns.n < gardenAnchors.lanterns.length) {
              const a = gardenAnchors.lanterns[gardenAnchors.lanterns.n++];
              a.x = ccx; a.z = ccz; a.gy = s.gy;
              a.fx = ccx; a.fy = fireY; a.fz = ccz;
              a.capY = kasaY + 0.09;
              a.phase = ((hs >>> 8) % 1000) / 1000;
            }
            continue;
          }
          if (s.facade === "bamboo") {
            if (gardenAnchors.bamboos.n < gardenAnchors.bamboos.length) {
              const a = gardenAnchors.bamboos[gardenAnchors.bamboos.n++];
              a.x = ccx; a.z = ccz; a.gy = s.gy; a.h = s.height;
              a.stalks = 3 + (hs & 1);
              a.phase = ((hs >>> 8) % 1000) / 1000 * 6.283;
              for (let k = 0; k < a.stalks && k < 4; k++) {
                a.ox[k] = (((hs >>> (k * 5 + 2)) % 100) / 100 - 0.5) * s.fw * 0.65;
                a.oz[k] = (((hs >>> (k * 5 + 9)) % 100) / 100 - 0.5) * s.fh * 0.65;
              }
            }
            continue;
          }
          // High-detail Minecraft/voxel trees: gnarled roots, multi-segment
          // trunks + limbs, dense stepped foliage tiers, hanging blossoms &
          // fallen leaf specks (zero smooth spheres!).
          const kind = s.facade === "maple" ? 0 : s.facade === "sakura" ? 1 : 2;
          const H = s.height;
          if (kind === 2) {
            // Detailed layered voxel niwaki pine / sculpted garden bonsai
            put(ccx, s.gy + 0.10, ccz, 0.48, 0.20, 0.48, "#454c46", 0, tp);         // mossy plinth
            put(ccx, s.gy + 0.22, ccz, 0.38, 0.08, 0.38, "#3a6642", 0, tp);         // moss cap
            put(ccx - 0.04, s.gy + 0.38, ccz, 0.14, 0.32, 0.14, "#543723", 0, tp);  // lower trunk
            put(ccx + 0.06, s.gy + 0.58, ccz + 0.04, 0.11, 0.24, 0.11, "#5c3d28", 0, tp); // crooked limb
            // 4 stepped voxel pine needle pads
            put(ccx - 0.22, s.gy + 0.56, ccz + 0.12, 0.46, 0.16, 0.42, "#2a5c37", 0, tp);
            put(ccx + 0.20, s.gy + 0.68, ccz - 0.10, 0.50, 0.18, 0.44, "#347042", 0, tp);
            put(ccx, s.gy + 0.84, ccz, 0.58, 0.20, 0.52, "#3f824e", 0, tp);
            put(ccx + 0.06, s.gy + 0.98, ccz - 0.04, 0.34, 0.14, 0.32, "#52995f", 0, tp);
          } else {
            // Flared voxel roots + crooked 2-segment trunk + diverging branches
            put(ccx, s.gy + 0.10, ccz, 0.44, 0.20, 0.44, "#422b1c", 0, tp);
            put(ccx + 0.16, s.gy + 0.07, ccz - 0.12, 0.24, 0.14, 0.22, "#4a3222", 0, tp);
            put(ccx, s.gy + H * 0.22, ccz, 0.24, H * 0.40, 0.24, "#543723", 0, tp);
            const lean = ((hs & 1) ? 1 : -1) * 0.10;
            put(ccx + lean, s.gy + H * 0.46, ccz - lean * 0.5, 0.18, H * 0.28, 0.18, "#5c3d28", 0, tp);
            // Visible diverging upper limbs
            put(ccx + 0.30, s.gy + H * 0.54, ccz + 0.18, 0.38, 0.10, 0.10, "#543723", 0.4, tp);
            put(ccx - 0.28, s.gy + H * 0.56, ccz - 0.20, 0.36, 0.10, 0.10, "#543723", -0.5, tp);

            const cols = kind === 1
              ? ["#f9a8d4", "#fbcfe8", "#f48fb1", "#fce7f3", "#ec7cb3"]
              : ["#c92a22", "#d93829", "#e86a2c", "#a81f18", "#f59e0b"];
            const bw = s.fw > 1 ? 1.55 : 1.15;
            // Core stepped voxel canopy (3 dense tiers)
            put(ccx, s.gy + H * 0.64, ccz, bw, 0.34, bw, cols[0], 0, tp);
            put(ccx + lean * 0.5, s.gy + H * 0.82, ccz, bw * 0.82, 0.32, bw * 0.82, cols[1], 0, tp);
            put(ccx, s.gy + H * 0.98, ccz, bw * 0.52, 0.24, bw * 0.52, cols[3], 0, tp);
            // 6 sculpted overhanging sub-clusters + hanging blossom/leaf tendrils
            for (let k = 0; k < 6; k++) {
              const ang = k * 1.047 + (hs & 7) * 0.4;
              const rad = 0.46 + (s.fw > 1 ? 0.26 : 0.14);
              const ox = Math.cos(ang) * rad;
              const oz = Math.sin(ang) * rad;
              const oy = H * (0.58 + (k % 3) * 0.12);
              const sz = 0.44 + ((hs >>> (k * 3 + 2)) % 28) / 100;
              put(ccx + ox, s.gy + oy, ccz + oz, sz, sz * 0.62, sz, cols[k % cols.length], 0, tp);
              if (k % 2 === 0) {
                // Hanging voxel blossom/leaf tendril
                put(ccx + ox * 1.15, s.gy + oy - 0.26, ccz + oz * 1.15, 0.18, 0.26, 0.18, cols[(k + 2) % cols.length], 0, tp);
              }
            }
            // Fallen blossom / maple leaf specks on ground around base
            put(ccx + 0.42, s.gy + 0.03, ccz + 0.34, 0.16, 0.03, 0.14, cols[1], 0, tp);
            put(ccx - 0.38, s.gy + 0.03, ccz - 0.28, 0.14, 0.03, 0.16, cols[0], 0, tp);
          }
          if (gardenAnchors.trees.n < gardenAnchors.trees.length) {
            const a = gardenAnchors.trees[gardenAnchors.trees.n++];
            a.x = ccx; a.z = ccz; a.gy = s.gy; a.h = H; a.kind = kind;
          }
        }
        // Detailed voxel pond flora: notched lily pads, multi-voxel lotus
        // blossoms, reed clusters with cattails, and mossy voxel river rocks.
        for (let w = 0; w < gardenAnchors.waters.n; w++) {
          const a = gardenAnchors.waters[w];
          const wh = hashCell(game.seed ^ 0x61c88647, Math.round(a.x + cx), Math.round(a.z + cz));
          const r = wh % 100;
          if (r < 40) {
            const lx = a.x + (((wh >>> 8) % 100) / 100 - 0.5) * 0.45;
            const lz = a.z + (((wh >>> 16) % 100) / 100 - 0.5) * 0.45;
            const lsz = 0.34 + ((wh >>> 4) % 4) * 0.07;
            const pCol = (wh & 1) ? "#367343" : "#448a52";
            // Notched multi-voxel lily pad
            put(lx, a.gy + 0.13, lz, lsz, 0.035, lsz * 0.85, pCol, 0, 1);
            put(lx + lsz * 0.14, a.gy + 0.13, lz - lsz * 0.14, lsz * 0.72, 0.035, lsz * 0.72, "#2f663b", 0, 1);
            if (r < 14) {
              // Multi-voxel lotus blossom (outer petals + bright golden center)
              const lCol = (wh & 2) ? "#fbcfe8" : "#f9a8d4";
              put(lx, a.gy + 0.18, lz, 0.22, 0.08, 0.12, lCol, 0, 1);
              put(lx, a.gy + 0.18, lz, 0.12, 0.08, 0.22, lCol, 0, 1);
              put(lx, a.gy + 0.23, lz, 0.09, 0.08, 0.09, "#fde68a", 0, 1);
            }
          } else if (r < 54) {
            // Voxel water reeds + brown cattail tips
            for (let k = 0; k < 3; k++) {
              const rx = a.x + (k - 1) * 0.18;
              const rz = a.z + (k === 1 ? 0.16 : -0.14);
              const rh = 0.45 + ((wh >>> (k * 4 + 3)) % 5) * 0.10;
              put(rx, a.gy + 0.12 + rh * 0.5, rz, 0.055, rh, 0.055, "#4d7c4f", 0, 1);
              if (k === 1) put(rx, a.gy + 0.12 + rh - 0.06, rz, 0.09, 0.16, 0.09, "#6b4423", 0, 1);
            }
          } else if (r < 64) {
            // Stepped mossy voxel river boulder
            put(a.x, a.gy + 0.14, a.z, 0.44, 0.22, 0.38, "#637068", 0, 1);
            put(a.x + 0.04, a.gy + 0.27, a.z - 0.03, 0.28, 0.09, 0.24, "#3e6e46", 0, 1);
          }
        }
        // Taiko-bashi: arched wooden crossings over pond cells.
        for (let b = 0; b < gardenAnchors.bridges.n; b++) {
          const a = gardenAnchors.bridges[b];
          const ax = a.axis === 0;
          const wood = "#8f5d38", rail = cpal.border, gold = "#eab308", tp = a.taper;
          put(a.x, a.gy + 0.32, a.z, ax ? 0.56 : 0.78, 0.11, ax ? 0.78 : 0.56, wood, 0, tp);
          for (const sgn of [-1, 1]) {
            put(a.x + (ax ? sgn * 0.44 : 0), a.gy + 0.18, a.z + (ax ? 0 : sgn * 0.44),
              ax ? 0.44 : 0.78, 0.11, ax ? 0.78 : 0.44, "#7a4e2e", 0, tp);
          }
          for (const sgn of [-1, 1]) {
            put(a.x + (ax ? 0 : sgn * 0.35), a.gy + 0.50, a.z + (ax ? sgn * 0.35 : 0),
              ax ? 1.18 : 0.08, 0.08, ax ? 0.08 : 1.18, rail, 0, tp);
            for (const sgn2 of [-1, 1]) {
              const px = a.x + (ax ? sgn2 * 0.52 : sgn * 0.35);
              const pz = a.z + (ax ? sgn * 0.35 : sgn2 * 0.52);
              put(px, a.gy + 0.37, pz, 0.08, 0.24, 0.08, rail, 0, tp);
              put(px, a.gy + 0.56, pz, 0.10, 0.09, 0.10, gold, 0, tp);
            }
          }
        }
        sandGarden.count = gi;
        sandGarden.instanceMatrix.needsUpdate = true;
        if (sandGarden.instanceColor) sandGarden.instanceColor.needsUpdate = true;
        sandGardenGlow.count = ggli;
        sandGardenGlow.instanceMatrix.needsUpdate = true;
        if (sandGardenGlow.instanceColor) sandGardenGlow.instanceColor.needsUpdate = true;
      }

      // issue #301: writeChristmasKit — streams the alpine Christmas-market
      // facades (chalet, stall, station, pine, greatfir, fir, woodshed, fence)
      // into the sandGarden / sandGardenGlow pools. The generic tower-tier
      // writer skips these facades via XMAS_KIT_FACADES so they are never
      // painted as grey city blocks with neon green CYBER bands.
      //
      // Color palette mirrors the arena reference in decor/christmas.js:
      //   SNOW    #f1f5f9   cream snow
      //   SNOW_D  #cbd8e3   shaded snow
      //   SPRUCE  #166534   frosted spruce (mid)
      //   SPRUCE_D #0f3d24  deep spruce
      //   SPRUCE_L #1f7a44  lit spruce
      //   TIMBER  #6b442a   cedar
      //   TIMBER_D #4a2f1d  dark timber
      //   TIMBER_L #8a5a37  light timber
      //   PLASTER #e6d8c2   chalet walls
      //   CRIMSON #dc2626   door / awning stripe
      //   AMBER   #fbbf24   hearth light (glow)
      //   GOLD    #fcd34d   star / ornament
      //   STONE_D #39434c   foundation
      //
      function writeChristmasKit() {
        const xmasKitOn = game.env.theme === "CHRISTMAS" &&
          !!(game.arch && game.arch.christmas && game.arch.christmas.style === "alpine-market");
        // The shared garden pools also carry the ARCTIC kit; writeGardenKit
        // owns clearing them when no kit is active.
        if (!xmasKitOn) return;
        // Colors as string constants (matching decor/christmas.js arena palette)
        const SNOW    = "#f1f5f9";
        const SNOW_D  = "#cbd8e3";
        const SPRUCE  = "#166534";
        const SPRUCE_D = "#0f3d24";
        const SPRUCE_L = "#1f7a44";
        const TIMBER  = "#6b442a";
        const TIMBER_D = "#4a2f1d";
        const TIMBER_L = "#8a5a37";
        const PLASTER = "#e6d8c2";
        // issue #301: every chalet in identical cream made the village read as one
        // flat pale mass. Per-instance cottage colours give it festive contrast.
        const COTTAGE = ["#e6d8c2", "#c9705a", "#7f9c7a", "#8fa8bd", "#e3c98a", "#b5736a"];
        const CRIMSON = "#dc2626";
        const AMBER   = "#fbbf24";
        const GOLD    = "#fcd34d";
        const STONE_D = "#39434c";
        const STONE   = "#4a5560";

        // Scratch colors — reuse the garden scratch to avoid allocation
        const tmpC = sandGardenC;
        let gi = 0, ggli = 0;

        // put: draw one solid box onto sandGarden (standard material)
        const put = (px, py, pz, sx, sy, sz, col, yaw, taper) => {
          if (gi >= SAND_GARDEN_MAX) return;
          dummy.position.set(px, py, pz);
          dummy.rotation.set(0, yaw || 0, 0);
          dummy.scale.set(sx, sy, sz);
          dummy.updateMatrix();
          sandGarden.setMatrixAt(gi, dummy.matrix);
          tmpC.set(col).multiplyScalar(0.45 + 0.55 * taper);
          if (taper < 1) { tmpC.multiplyScalar(0.35 + 0.65 * taper); tmpC.lerp(matHorizon.color, 1 - taper); }
          sandGarden.setColorAt(gi, tmpC);
          gi++;
        };
        // putGlow: draw one emissive box onto sandGardenGlow (basic material, toneMapped=false)
        const putGlow = (px, py, pz, sx, sy, sz, col, taper) => {
          if (ggli >= SAND_GARDEN_GLOW_MAX) return;
          dummy.position.set(px, py, pz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(sx, sy, sz);
          dummy.updateMatrix();
          sandGardenGlow.setMatrixAt(ggli, dummy.matrix);
          tmpC.set(col).multiplyScalar(0.5 + 0.5 * taper);
          if (taper < 1) tmpC.lerp(matHorizon.color, 1 - taper);
          sandGardenGlow.setColorAt(ggli, tmpC);
          ggli++;
        };

        // Snow cap helper: always draws a thin snow layer on top of a roof
        const snowCap = (px, py, pz, sx, sz, taper) => {
          put(px, py, pz, sx, 0.10, sz, SNOW, 0, taper);
        };

        for (let t = 0; t < structSlotCount; t++) {
          const s = structSlots[t];
          if (!XMAS_KIT_FACADES.has(s.facade)) continue;
          const ccx = s.ax + (s.fw - 1) / 2 - cx, ccz = s.ay + (s.fh - 1) / 2 - cz;
          const tp = s.taper;
          const hs = hashCell(game.seed ^ 0x2c0d15e5, s.ax, s.ay);
          const W = s.fw * 0.94, D = s.fh * 0.94, H = s.height;

          if (s.facade === "chalet") {
            // ---- CHALET: stepped gabled roof + snow cap, cream walls, red door, amber windows ----
            const wallH = H * 0.52;
            // Foundation
            put(ccx, s.gy + 0.06, ccz, W + 0.20, 0.12, D + 0.16, STONE_D, 0, tp);
            // Walls (per-instance cottage colour)
            put(ccx, s.gy + 0.12 + wallH / 2, ccz, W * 0.88, wallH, D * 0.88, COTTAGE[hs % COTTAGE.length], 0, tp);
            // Corner posts (dark timber)
            for (const sx of [-1, 1]) {
              for (const sz of [-1, 1]) {
                put(ccx + sx * W * 0.44, s.gy + 0.12 + wallH / 2, ccz + sz * D * 0.44,
                  0.10, wallH, 0.10, TIMBER_D, 0, tp);
              }
            }
            // Eave beam
            put(ccx, s.gy + 0.12 + wallH + 0.06, ccz, W + 0.30, 0.10, D + 0.26, TIMBER_L, 0, tp);
            // Stepped gabled roof (3 tiers, dark timber)
            const rBase = s.gy + 0.12 + wallH + 0.12;
            put(ccx, rBase + 0.08, ccz, W + 0.40, 0.16, D + 0.36, TIMBER_D, 0, tp);
            put(ccx, rBase + 0.24, ccz, W * 0.74, 0.16, D * 0.70, TIMBER_D, 0, tp);
            put(ccx, rBase + 0.40, ccz, W * 0.42, 0.14, D * 0.44, TIMBER_D, 0, tp);
            // Snow caps on each roof tier
            snowCap(ccx, rBase + 0.18, ccz, W + 0.36, D + 0.32, tp);
            snowCap(ccx, rBase + 0.34, ccz, W * 0.72, D * 0.68, tp);
            snowCap(ccx, rBase + 0.50, ccz, W * 0.40, D * 0.42, tp);
            // Chimney
            const chOx = ((hs & 1) ? -1 : 1) * W * 0.28;
            const chOz = ((hs & 2) ? -1 : 1) * D * 0.22;
            put(ccx + chOx, rBase + 0.30, ccz + chOz, 0.22, 0.44, 0.22, STONE, 0, tp);
            snowCap(ccx + chOx, rBase + 0.54, ccz + chOz, 0.20, 0.20, tp);
            // Red door (front face = +z)
            put(ccx, s.gy + 0.12 + wallH * 0.38, ccz + D * 0.45, 0.36, wallH * 0.68, 0.08, CRIMSON, 0, tp);
            // Snow sill over door
            put(ccx, s.gy + 0.12 + wallH * 0.74, ccz + D * 0.46, 0.52, 0.07, 0.10, SNOW, 0, tp);
            // Doorstep snow
            put(ccx, s.gy + 0.06, ccz + D * 0.50, 0.44, 0.06, 0.22, SNOW, 0, tp);
            // Amber windows (glow) — two on the front face
            const winY = s.gy + 0.12 + wallH * 0.50;
            const winZ = ccz + D * 0.46;
            const winOx = W * 0.26;
            putGlow(ccx - winOx, winY, winZ, 0.28, 0.26, 0.06, AMBER, tp);
            putGlow(ccx + winOx, winY, winZ, 0.28, 0.26, 0.06, AMBER, tp);
            // Side windows (one per side)
            putGlow(ccx - W * 0.45, winY, ccz, 0.06, 0.22, 0.22, AMBER, tp);
            putGlow(ccx + W * 0.45, winY, ccz, 0.06, 0.22, 0.22, AMBER, tp);
            // Window frames (dark timber)
            put(ccx - winOx, winY, winZ + 0.02, 0.32, 0.30, 0.04, TIMBER, 0, tp);
            put(ccx + winOx, winY, winZ + 0.02, 0.32, 0.30, 0.04, TIMBER, 0, tp);
            continue;
          }

          if (s.facade === "stall") {
            // ---- STALL: small body + striped canopy ----
            const bodyH = H * 0.40;
            // Counter body
            put(ccx, s.gy + bodyH / 2, ccz, W * 0.90, bodyH, D * 0.90, TIMBER, 0, tp);
            // Counter top (light timber)
            put(ccx, s.gy + bodyH + 0.05, ccz, W * 0.96, 0.08, D * 0.96, TIMBER_L, 0, tp);
            // Back board
            put(ccx, s.gy + bodyH * 0.6, ccz - D * 0.42, W * 0.86, bodyH * 0.8, 0.08, TIMBER_D, 0, tp);
            // Corner posts (tall enough to hold canopy)
            const postH = H * 0.72;
            for (const sx of [-1, 1]) {
              for (const sz of [-1, 1]) {
                put(ccx + sx * W * 0.42, s.gy + postH / 2, ccz + sz * D * 0.42,
                  0.08, postH, 0.08, TIMBER, 0, tp);
              }
            }
            // Striped canopy: 5 stripes alternating CRIMSON / SNOW
            const canopyY = s.gy + postH + 0.06;
            const stripeW = (W + 0.20) / 5;
            for (let i = 0; i < 5; i++) {
              const c = (i & 1) ? CRIMSON : SNOW;
              const sx0 = ccx - (W + 0.20) / 2 + stripeW * (i + 0.5);
              put(sx0, canopyY, ccz, stripeW * 0.92, 0.07, D + 0.24, c, 0, tp);
              // Snow dusting on alternating stripes
              if (!(i & 1)) snowCap(sx0, canopyY + 0.05, ccz, stripeW * 0.88, D + 0.20, tp);
            }
            // Goods on counter (small colored blocks)
            const goodsCols = [CRIMSON, GOLD, SPRUCE_L, "#e6d8c2"];
            for (let g = 0; g < 4; g++) {
              const gx = ccx - W * 0.28 + g * W * 0.20;
              put(gx, s.gy + bodyH + 0.14, ccz, 0.18, 0.14, 0.18, goodsCols[g], 0, tp);
            }
            continue;
          }

          if (s.facade === "station") {
            // ---- STATION: wider building + platform + gable ----
            const wallH = H * 0.48;
            // Foundation / platform base (stone)
            put(ccx, s.gy + 0.08, ccz, W + 0.50, 0.16, D + 0.50, STONE_D, 0, tp);
            // Platform edge (light timber strip)
            put(ccx, s.gy + 0.18, ccz, W + 0.60, 0.06, D + 0.60, TIMBER_L, 0, tp);
            // Main walls (plaster)
            put(ccx, s.gy + 0.20 + wallH / 2, ccz, W * 0.92, wallH, D * 0.88, PLASTER, 0, tp);
            // Corner posts
            for (const sx of [-1, 1]) {
              for (const sz of [-1, 1]) {
                put(ccx + sx * W * 0.46, s.gy + 0.20 + wallH / 2, ccz + sz * D * 0.44,
                  0.12, wallH, 0.12, TIMBER_D, 0, tp);
              }
            }
            // Eave beam
            put(ccx, s.gy + 0.20 + wallH + 0.07, ccz, W + 0.56, 0.12, D + 0.52, TIMBER_L, 0, tp);
            // Gabled roof (2 tiers)
            const rBase = s.gy + 0.20 + wallH + 0.14;
            put(ccx, rBase + 0.10, ccz, W + 0.50, 0.18, D + 0.46, TIMBER_D, 0, tp);
            put(ccx, rBase + 0.28, ccz, W * 0.60, 0.16, D * 0.60, TIMBER_D, 0, tp);
            // Snow caps on roof
            snowCap(ccx, rBase + 0.20, ccz, W + 0.46, D + 0.42, tp);
            snowCap(ccx, rBase + 0.38, ccz, W * 0.58, D * 0.58, tp);
            // Sign board (front face)
            put(ccx, rBase + 0.08, ccz + D * 0.50, W * 0.60, 0.20, 0.06, TIMBER, 0, tp);
            // Amber windows (3 across the front)
            const winY = s.gy + 0.20 + wallH * 0.48;
            const winZ = ccz + D * 0.45;
            for (let w = -1; w <= 1; w++) {
              putGlow(ccx + w * W * 0.28, winY, winZ, 0.24, 0.22, 0.06, AMBER, tp);
              put(ccx + w * W * 0.28, winY, winZ + 0.02, 0.28, 0.26, 0.04, TIMBER, 0, tp);
            }
            // Side windows
            putGlow(ccx - W * 0.46, winY, ccz, 0.06, 0.18, 0.18, AMBER, tp);
            putGlow(ccx + W * 0.46, winY, ccz, 0.06, 0.18, 0.18, AMBER, tp);
            // Platform canopy posts (2 tall posts flanking the front)
            const canopyPostH = H * 0.68;
            for (const sx of [-1, 1]) {
              put(ccx + sx * W * 0.36, s.gy + 0.18 + canopyPostH / 2, ccz + D * 0.52,
                0.10, canopyPostH, 0.10, TIMBER, 0, tp);
            }
            // Platform canopy (flat roof over the platform)
            put(ccx, s.gy + 0.18 + canopyPostH + 0.05, ccz + D * 0.30,
              W * 0.80, 0.08, D * 0.56, TIMBER_D, 0, tp);
            snowCap(ccx, s.gy + 0.18 + canopyPostH + 0.10, ccz + D * 0.30,
              W * 0.78, D * 0.54, tp);
            continue;
          }

          if (s.facade === "pine" || s.facade === "fir" || s.facade === "greatfir") {
            // ---- PINE / FIR / GREATFIR: stacked conical tiers ----
            // greatfir is larger and has golden lights + star
            const isGreat = s.facade === "greatfir";
            const isFir = s.facade === "fir";
            // Scale tree to fill the footprint and height
            const treeW = Math.min(W, D) * (isGreat ? 0.80 : 0.72);
            const trunkH = H * (isGreat ? 0.18 : 0.14);
            const crownH = H - trunkH;
            // Trunk (dark timber cylinder approximation)
            put(ccx, s.gy + trunkH / 2, ccz, 0.28, trunkH, 0.28, TIMBER_D, 0, tp);
            // 4 conical tiers (bottom to top), each tier a box that narrows
            const nTiers = 4;
            for (let ti = 0; ti < nTiers; ti++) {
              const frac = ti / nTiers;
              const tierY = s.gy + trunkH + crownH * (frac * 0.90 + 0.10);
              const tierH = crownH / nTiers * 0.88;
              // Width narrows toward the top
              const tierW = treeW * (1.0 - frac * 0.65);
              const tierD = tierW; // square cross-section
              // Color: darker at bottom, lighter at top
              const col = ti === 0 ? SPRUCE_D : ti === 1 ? SPRUCE : ti === 2 ? SPRUCE_L : SPRUCE;
              put(ccx, tierY + tierH / 2, ccz, tierW, tierH, tierD, col, 0, tp);
              // Snow cap on each tier (thin layer on top)
              if (ti < 3) {
                const snowY = tierY + tierH + 0.02;
                put(ccx, snowY, ccz, tierW * 0.90, 0.07, tierD * 0.90, SNOW, 0, tp);
              } else {
                // Top tier gets a pointed snow cap
                put(ccx, tierY + tierH + 0.06, ccz, tierW * 0.50, 0.10, tierD * 0.50, SNOW, 0, tp);
              }
            }
            // Great fir: golden lights (garland) + star on top
            if (isGreat) {
              // 8 lights around the mid-tier
              const lightY = s.gy + trunkH + crownH * 0.40;
              const lightR = treeW * 0.38;
              for (let li = 0; li < 8; li++) {
                const a = (li / 8) * Math.PI * 2;
                const lx = ccx + Math.cos(a) * lightR;
                const lz = ccz + Math.sin(a) * lightR;
                putGlow(lx, lightY, lz, 0.10, 0.10, 0.10, (li & 1) ? GOLD : AMBER, tp);
              }
              // Star on top (cross shape)
              const starY = s.gy + H + 0.08;
              putGlow(ccx, starY, ccz, 0.18, 0.18, 0.18, GOLD, tp);
              putGlow(ccx, starY + 0.06, ccz, 0.40, 0.08, 0.08, GOLD, tp);
              putGlow(ccx, starY + 0.06, ccz, 0.08, 0.08, 0.40, GOLD, tp);
              // Fill the star anchor for the M2/M3 rig
              if (christmasAnchors.firs.n < christmasAnchors.firs.length) {
                const fa = christmasAnchors.firs[christmasAnchors.firs.n++];
                fa.x = ccx; fa.z = ccz; fa.gy = s.gy;
                fa.h = H; fa.crownY = s.gy + H * 0.7;
                fa.star = 1; fa.starY = s.gy + H + 0.16; fa.lights = 8;
              }
            }
            // Fir-cluster: small gift at the base
            if (isFir && (hs & 3) === 0) {
              put(ccx + 0.30, s.gy + 0.10, ccz + 0.24, 0.18, 0.18, 0.18,
                ((hs >>> 2) & 1) ? CRIMSON : SPRUCE_L, 0, tp);
            }
            continue;
          }

          if (s.facade === "woodshed") {
            // ---- WOODSHED: small plain brown + snow cap ----
            const wallH = H * 0.60;
            put(ccx, s.gy + wallH / 2, ccz, W * 0.88, wallH, D * 0.88, TIMBER_D, 0, tp);
            // Horizontal plank lines (darker timber strips)
            for (let p = 0; p < 3; p++) {
              const py = s.gy + wallH * (0.20 + p * 0.28);
              put(ccx, py, ccz + D * 0.45, W * 0.86, 0.04, 0.04, TIMBER, 0, tp);
            }
            // Flat roof with slight overhang
            put(ccx, s.gy + wallH + 0.06, ccz, W + 0.18, 0.10, D + 0.18, TIMBER, 0, tp);
            // Snow cap on roof
            snowCap(ccx, s.gy + wallH + 0.12, ccz, W + 0.14, D + 0.14, tp);
            continue;
          }

          if (s.facade === "fence") {
            // ---- FENCE: thin rails ----
            const axis = s.fw >= s.fh ? 0 : 1;
            const span = axis === 0 ? s.fw : s.fh;
            const railH = s.height * 0.70;
            // Two horizontal rails
            for (let r = 0; r < 2; r++) {
              const ry = s.gy + railH * (0.38 + r * 0.38);
              put(ccx, ry, ccz,
                axis === 0 ? span * 0.96 : 0.06, 0.06,
                axis === 0 ? 0.06 : span * 0.96,
                TIMBER, 0, tp);
            }
            // Posts at each end and midpoint
            const nPosts = Math.max(2, Math.round(span));
            for (let p = 0; p < nPosts; p++) {
              const frac = p / (nPosts - 1) - 0.5;
              const px = ccx + (axis === 0 ? frac * span * 0.94 : 0);
              const pz = ccz + (axis === 1 ? frac * span * 0.94 : 0);
              put(px, s.gy + railH * 0.50, pz, 0.06, railH, 0.06, TIMBER_D, 0, tp);
              // Snow cap on post top
              put(px, s.gy + railH + 0.04, pz, 0.05, 0.05, 0.05, SNOW, 0, tp);
            }
            continue;
          }
        }

        sandGarden.count = gi;
        sandGarden.instanceMatrix.needsUpdate = true;
        if (sandGarden.instanceColor) sandGarden.instanceColor.needsUpdate = true;
        sandGardenGlow.count = ggli;
        sandGardenGlow.instanceMatrix.needsUpdate = true;
        if (sandGardenGlow.instanceColor) sandGardenGlow.instanceColor.needsUpdate = true;
      }

      function updateTowerCutaway(ts = 0) {
        if (!game.sandbox || (towerCount === 0 && structSlotCount === 0)) return;
        computeTowerCutMarks();
        computeStructCutMarks();
        const shaking = game.env.weather === "HURRICANE" || game.env.weather === "STORM";
        let changed = shaking || sandShakeActive;
        sandShakeActive = shaking;
        if (!changed) {
          for (let t = 0; t < towerCount; t++) {
            if (cutMark[t] !== prevCutMark[t]) { changed = true; break; }
          }
        }
        if (!changed) {
          for (let t = 0; t < structSlotCount; t++) {
            if (structCutMark[t] !== prevStructCutMark[t]) { changed = true; break; }
          }
        }
        if (!changed) return;
        prevCutMark.set(cutMark);
        prevStructCutMark.set(structCutMark);
        writeTowerKits(ts);
      }

      // Steam plumes over street vents near the camera focus — pooled voxel
      // puffs on a 110ms hash quantum (zero per-frame allocation), the same
      // language as the arena city's corner vents.
      function updateSandPlumes(ts) {
        sandPlumes.count = 0;
        if (!game.sandbox || ventCount === 0) return;
        const fxw = cam.target.x, fzw = cam.target.z;
        const q = Math.floor(ts / 110);
        let pi = 0;
        for (let v = 0; v < ventCount && pi + 1 < PLUME_MAX; v++) {
          const vent = ventSlots[v];
          const dx = vent.wx - fxw, dz = vent.wz - fzw;
          if (dx * dx + dz * dz > PLUME_RANGE * PLUME_RANGE) continue;
          const n = hashCell(0x573a11, v, q);
          const k0 = ((n >>> 8) % 1000) / 1000;
          for (let s = 0; s < 2 && pi + 1 < PLUME_MAX; s++) {
            const k = (k0 + s * 0.5 + q * 0.09) % 1;
            dummy.position.set(vent.wx + Math.sin(k * 9 + v) * 0.22 * k, vent.wy + 0.25 + k * 2.6, vent.wz + Math.cos(k * 7 + v) * 0.18 * k);
            dummy.rotation.set(0, k * 3 + v, 0);
            const sc = 0.16 + k * 0.5;
            dummy.scale.set(sc, sc * 0.75, sc);
            dummy.updateMatrix();
            sandPlumes.setMatrixAt(pi++, dummy.matrix);
          }
        }
        sandPlumes.count = pi;
        sandPlumes.instanceMatrix.needsUpdate = true;
      }

      // Monorail trains (CYBER-only, true world-space): multi-part Tokyo
      function updateSandTrains(ts) {
        sandTrains.count = 0;
        if (!hasCyberCityLife()) return;
        const obs = game.env.obstacles;
        const av = avenueStep(obs);
        if (av <= 0 || !districtActive(obs)) return;
        const strata = sandboxSkin(game.env.theme).groundY || null;
        const seed = game.seed;
        const t = ts * 0.001;
        const span = 2 * SAND_HALF;
        const loX = cam.target.x - SAND_HALF;
        const loZ = cam.target.z - SAND_HALF;
        let ti = 0;
        const kLo = Math.ceil((sandOY - SAND_HALF) / av), kHi = Math.floor((sandOY + SAND_HALF) / av);
        for (let k = kLo; k <= kHi && ti < SAND_TRAIN_MAX - 10; k++) {
          if (((k % 3) + 3) % 3 !== 1) continue;
          const wy = k * av;
          const lineZ = wy - cz;
          const h = hashCell(seed ^ 0x70a11c, k, 0);
          const dir = (h & 1) ? 1 : -1;
          const speed = 3.6 + ((h >>> 3) % 5) * 0.7;
          const glide = (((h >>> 7) % 1000) / 1000) * span + dir * speed * t;
          const headX = loX + (((glide - loX) % span) + span) % span;
          const gy = strata ? groundYAt(seed, Math.round(headX + cx), wy, strata) : 0;
          const y = 3.44 + gy;
          const accent = ((h >>> 1) & 1) ? 0x22d3ee : 0xec4899;
          for (let c = 0; c < 3 && ti < SAND_TRAIN_MAX - 3; c++) {
            const px = headX - dir * c * 1.1;
            // dark steel car body
            dummy.position.set(px, y, lineZ);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(0.98, 0.36, 0.42);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(0x141d3c);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
            // bright window band
            dummy.position.set(px, y + 0.05, lineZ);
            dummy.scale.set(0.8, 0.12, 0.44);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(0xdff6ff);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
            // neon accent skirt
            dummy.position.set(px, y - 0.14, lineZ);
            dummy.scale.set(0.98, 0.07, 0.44);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(accent);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
          }
          // front headlight
          if (ti < SAND_TRAIN_MAX) {
            dummy.position.set(headX + dir * 0.52, y, lineZ);
            dummy.scale.set(0.08, 0.14, 0.24);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(0xfef9c3);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
          }
        }
        const kLo2 = Math.ceil((sandOX - SAND_HALF) / av), kHi2 = Math.floor((sandOX + SAND_HALF) / av);
        for (let k = kLo2; k <= kHi2 && ti < SAND_TRAIN_MAX - 10; k++) {
          if (((k % 3) + 3) % 3 !== 2) continue;
          const wx = k * av;
          const lineX = wx - cx;
          const h = hashCell(seed ^ 0x70a11c, k, 1);
          const dir = (h & 1) ? 1 : -1;
          const speed = 3.6 + ((h >>> 3) % 5) * 0.7;
          const glide = (((h >>> 7) % 1000) / 1000) * span + dir * speed * t;
          const headZ = loZ + (((glide - loZ) % span) + span) % span;
          const gy = strata ? groundYAt(seed, wx, Math.round(headZ + cz), strata) : 0;
          const y = 3.44 + gy;
          const accent = ((h >>> 1) & 1) ? 0xec4899 : 0x22d3ee;
          for (let c = 0; c < 3 && ti < SAND_TRAIN_MAX - 3; c++) {
            const pz = headZ - dir * c * 1.1;
            dummy.position.set(lineX, y, pz);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(0.42, 0.36, 0.98);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(0x141d3c);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
            dummy.position.set(lineX, y + 0.05, pz);
            dummy.scale.set(0.44, 0.12, 0.8);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(0xdff6ff);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
            dummy.position.set(lineX, y - 0.14, pz);
            dummy.scale.set(0.44, 0.07, 0.98);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(accent);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
          }
          if (ti < SAND_TRAIN_MAX) {
            dummy.position.set(lineX, y, headZ + dir * 0.52);
            dummy.scale.set(0.24, 0.14, 0.08);
            dummy.updateMatrix();
            sandTrains.setMatrixAt(ti, dummy.matrix);
            sandTrainC.set(0xfef9c3);
            sandTrains.setColorAt(ti, sandTrainC);
            ti++;
          }
        }
        sandTrains.count = ti;
        sandTrains.instanceMatrix.needsUpdate = true;
        if (sandTrains.instanceColor) sandTrains.instanceColor.needsUpdate = true;
      }

      // Ground traffic (CYBER-only, true world-space): voxel cars gliding
      // both directions along every avenue line. True world-space wrap keeps
      // every car 100% independent of worm movement, stops, or deaths.
      function updateSandTraffic(ts) {
        sandTraffic.count = 0;
        if (!hasCyberCityLife()) return;
        const obs = game.env.obstacles;
        const av = avenueStep(obs);
        if (av <= 0 || !districtActive(obs)) return;
        const strata = sandboxSkin(game.env.theme).groundY || null;
        const seed = game.seed;
        const t = ts * 0.001;
        const span = 2 * SAND_HALF;
        const loX = cam.target.x - SAND_HALF;
        const loZ = cam.target.z - SAND_HALF;
        let ti = 0;
        const kLo = Math.ceil((sandOY - SAND_HALF) / av), kHi = Math.floor((sandOY + SAND_HALF) / av);
        for (let k = kLo; k <= kHi && ti < SAND_TRAFFIC_MAX - 3; k++) {
          const wy = k * av;
          const h = hashCell(seed ^ 0x7caff1c, k, 0);
          for (let lane = 0; lane < 2 && ti < SAND_TRAFFIC_MAX - 3; lane++) {
            const dir = lane === 0 ? 1 : -1;
            const laneZ = wy - cz + dir * 0.16;
            const nCars = 1 + ((h >>> (4 + lane * 3)) % 2);
            for (let c = 0; c < nCars && ti < SAND_TRAFFIC_MAX - 3; c++) {
              const phase = ((h >>> (8 + lane * 4 + c * 2)) % 1000) / 1000;
              const speed = 2.6 + ((h >>> (17 + lane * 2 + c)) % 7) * 0.45;
              const glide = phase * span + dir * speed * t;
              const headX = loX + (((glide - loX) % span) + span) % span;
              const gy = strata ? groundYAt(seed, Math.round(headX + cx), wy, strata) : 0;
              dummy.position.set(headX, 0.13 + gy, laneZ);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(0.68, 0.22, 0.24);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(TRAFFIC_BODY[(h >>> (20 + c * 3)) % TRAFFIC_BODY.length]);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
              dummy.position.set(headX - dir * 0.08, 0.3 + gy, laneZ);
              dummy.scale.set(0.34, 0.14, 0.22);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(CAR_GLASS).multiplyScalar(0.5);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
              dummy.position.set(headX + dir * 0.35, 0.14 + gy, laneZ);
              dummy.scale.set(0.05, 0.06, 0.2);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(0xffe9b8);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
              dummy.position.set(headX - dir * 0.35, 0.14 + gy, laneZ);
              dummy.scale.set(0.05, 0.06, 0.2);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(0xff4466);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
            }
          }
        }
        const kLo2 = Math.ceil((sandOX - SAND_HALF) / av), kHi2 = Math.floor((sandOX + SAND_HALF) / av);
        for (let k = kLo2; k <= kHi2 && ti < SAND_TRAFFIC_MAX - 3; k++) {
          const wx = k * av;
          const h = hashCell(seed ^ 0x7caff1c, k, 1);
          for (let lane = 0; lane < 2 && ti < SAND_TRAFFIC_MAX - 3; lane++) {
            const dir = lane === 0 ? 1 : -1;
            const laneX = wx - cx + dir * 0.16;
            const nCars = 1 + ((h >>> (4 + lane * 3)) % 2);
            for (let c = 0; c < nCars && ti < SAND_TRAFFIC_MAX - 3; c++) {
              const phase = ((h >>> (8 + lane * 4 + c * 2)) % 1000) / 1000;
              const speed = 2.6 + ((h >>> (17 + lane * 2 + c)) % 7) * 0.45;
              const glide = phase * span + dir * speed * t;
              const headZ = loZ + (((glide - loZ) % span) + span) % span;
              const gy = strata ? groundYAt(seed, wx, Math.round(headZ + cz), strata) : 0;
              dummy.position.set(laneX, 0.13 + gy, headZ);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(0.24, 0.22, 0.68);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(TRAFFIC_BODY[(h >>> (20 + c * 3)) % TRAFFIC_BODY.length]);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
              dummy.position.set(laneX, 0.3 + gy, headZ - dir * 0.08);
              dummy.scale.set(0.22, 0.14, 0.34);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(CAR_GLASS).multiplyScalar(0.5);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
              dummy.position.set(laneX, 0.14 + gy, headZ + dir * 0.35);
              dummy.scale.set(0.2, 0.06, 0.05);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(0xffe9b8);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
              dummy.position.set(laneX, 0.14 + gy, headZ - dir * 0.35);
              dummy.scale.set(0.2, 0.06, 0.05);
              dummy.updateMatrix();
              sandTraffic.setMatrixAt(ti, dummy.matrix);
              sandTrafficC.set(0xff4466);
              sandTraffic.setColorAt(ti, sandTrafficC);
              ti++;
            }
          }
        }
        sandTraffic.count = ti;
        sandTraffic.instanceMatrix.needsUpdate = true;
        if (sandTraffic.instanceColor) sandTraffic.instanceColor.needsUpdate = true;
      }

      // Living CYBER pedestrians (CYBER-only, true world-space, zero-alloc):
      function updateSandPeople(ts) {
        sandPeople.count = 0;
        if (!hasCyberCityLife()) return;
        const t = ts * 0.001;
        let pepi = 0;
        const writePed = (px, py, pz, hs, sc, jacket, headCol) => {
          if (sc < 0.08 || pepi >= SAND_PERSON_MAX - 1) return;
          const bH = 0.28 * hs * sc;
          dummy.position.set(px, py + bH * 0.5, pz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0.15 * sc, bH, 0.12 * sc);
          dummy.updateMatrix();
          sandPeople.setMatrixAt(pepi, dummy.matrix);
          sandPeopleC.set(jacket);
          sandPeople.setColorAt(pepi, sandPeopleC);
          pepi++;
          const hS = 0.11 * sc;
          dummy.position.set(px, py + bH + hS * 0.55, pz);
          dummy.scale.set(hS, hS, hS);
          dummy.updateMatrix();
          sandPeople.setMatrixAt(pepi, dummy.matrix);
          sandPeopleC.set(headCol);
          sandPeople.setColorAt(pepi, sandPeopleC);
          pepi++;
        };
        // 1. Sidewalk roamers & store-goers
        for (let i = 0; i < pedStreetCount && pepi < SAND_PERSON_MAX - 1; i++) {
          const p = pedStreetSlots[i];
          const span = Math.max(0.4, p.hi - p.lo);
          // Triangle wave in world space (0..1..0) driven purely by wall clock t
          const cyc = ((t * p.speed + p.phase) / span) % 2;
          const u = cyc < 1 ? cyc : 2 - cyc;
          const sPos = p.lo + u * span;
          let sc = 1;
          let latShift = 0;
          if (p.hasDoor) {
            // Duck into storefront doorway when near doorS
            const dDoor = Math.abs(sPos - p.doorS);
            if (dDoor < 0.35) {
              const k = 1 - dDoor / 0.35;   // 0 at edge, 1 at door center
              latShift = p.doorSide * 0.18 * k;
              sc = k > 0.65 ? 0 : 1 - k * 1.15;
            }
          }
          const bob = Math.abs(Math.sin(t * 7.5 + p.phase)) * 0.025;
          const px = p.alongX ? sPos : p.wx + latShift;
          const pz = p.alongX ? p.wz + latShift : sPos;
          writePed(px, p.gy + 0.02 + bob, pz, p.hScale, sc, p.jacket, p.head);
        }
        // 2. Rooftop patrols (non-sandbox citylife.js parity)
        for (let i = 0; i < pedRoofCount && pepi < SAND_PERSON_MAX - 1; i++) {
          const rp = pedRoofSlots[i];
          if (rp.structIdx >= 0 && structCutMark[rp.structIdx]) continue;
          const cyc = ((t * rp.speed + rp.phase) / (rp.span * 2)) % 2;
          const u = (cyc < 1 ? cyc : 2 - cyc) * 2 - 1;   // -1..1
          const bob = Math.abs(Math.sin(t * 6.0 + rp.phase)) * 0.02;
          const px = rp.wx + (rp.alongX ? u * rp.span : 0);
          const pz = rp.wz + (rp.alongX ? 0 : u * rp.span);
          writePed(px, rp.topY + 0.01 + bob, pz, rp.hScale, 1, rp.jacket, rp.head);
        }
        // 3. Subway stairwell commuters (descending underground & ascending out)
        for (let i = 0; i < subwayCount && pepi < SAND_PERSON_MAX - 3; i++) {
          const sl = subwaySlots[i];
          for (let c = 0; c < 2 && pepi < SAND_PERSON_MAX - 1; c++) {
            const cSeed = sl.seed ^ (c * 0x3b71);
            const ph = ((cSeed >>> 4) % 1000) / 1000;
            const entering = c === 0;
            // 6.5s cycle: 0..0.45 approach street -> 0.45..0.75 descend stairs -> 0.75..1.0 underground
            const cyc = (t * 0.16 + ph) % 1;
            const prog = entering ? cyc : (1 - cyc);
            if (prog > 0.78) continue;   // underground inside the metro
            let dist, depth, sc;
            if (prog < 0.45) {
              // walking along the sidewalk toward the entrance
              dist = (1 - prog / 0.45) * 1.1 + 0.25;
              depth = 0;
              sc = 1;
            } else {
              // descending the stairwell underground
              const d = (prog - 0.45) / 0.33;   // 0..1
              dist = 0.25 * (1 - d);
              depth = d * 0.52;
              sc = Math.max(0, 1 - d * 0.85);
            }
            const bob = Math.abs(Math.sin(t * 7.2 + ph * 19)) * 0.02;
            const off = sl.dir * dist;
            const px = sl.wx + (sl.alongX ? off : 0);
            const pz = sl.wz + (sl.alongX ? 0 : off);
            const jacket = PED_JACKET[(cSeed >>> 12) % PED_JACKET.length];
            const headCol = PED_SKIN[(cSeed >>> 16) % PED_SKIN.length];
            writePed(px, sl.gy + 0.02 - depth + bob, pz, 0.96, sc, jacket, headCol);
          }
        }
        sandPeople.count = pepi;
        sandPeople.instanceMatrix.needsUpdate = true;
        if (sandPeople.instanceColor) sandPeople.instanceColor.needsUpdate = true;
      }

      // Per-frame sand floor color path (issue #62): cached base tile colors
      function shadeSandFloor() {
        const x0 = sandOX - SAND_HALF, y0 = sandOY - SAND_HALF;
        const cyber = game.env.theme === "CYBER";
        // worm#55: garden ground pass — moss terraces read green and raked
        const garden = game.env.theme === "GARDEN" &&
          !!(game.arch && game.arch.garden && game.arch.garden.style === "zen");
        // issue #301: the alpine village must sit on drifted snow, not city
        // asphalt. cpal.grid is a dark grey for CHRISTMAS, so the floor read as a
        // plowed lot under the chalets no matter how good the facades looked.
        const xmas = game.env.theme === "CHRISTMAS" &&
          !!(game.arch && game.arch.christmas && game.arch.christmas.style === "alpine-market");
        for (let y = y0; y < y0 + SAND_WIN; y++) {
          for (let x = x0; x < x0 + SAND_WIN; x++) {
            const gi = (y - y0) * SAND_WIN + (x - x0);
            const ci = gi * 3;
            tmpColor.setRGB(sandBase[ci], sandBase[ci + 1], sandBase[ci + 2]);
            if (cyber) {
              const te = sandTrail.energyAt(x, y);
              if (te > 0.01) tmpColor.lerp(cyberTrail, te * tune.trailGain);
            }
            if (garden) {
              const band = sandBandBuf[gi];
              if (band === BAND.TERRACE) {
                // Lush stepped moss hill with subtle Minecraft-style tile variation
                const mv = ((hashCell(game.seed ^ 0x41b2c3, x, y) & 7) - 3) * 0.025;
                tmpColor.lerp(sandMossC, 0.62).multiplyScalar(1 + mv);
              } else if (band === BAND.BASE) {
                // Contiguous karesansui raked-sand courtyards in deterministic
                // pockets, alternating with mossy garden meadow.
                const px = Math.floor(x / 8), py = Math.floor(y / 8);
                const isSandCourt = (hashCell(game.seed ^ 0x51a7e9, px, py) % 100) < 34;
                if (isSandCourt) {
                  tmpColor.lerp((y & 1) === 0 ? sandRakedC : sandRakedGrooveC, 0.78);
                } else if ((y & 1) === 0) {
                  tmpColor.multiplyScalar(0.95);
                }
              }
            }
            if (xmas) {
              const band = sandBandBuf[gi];
              const dv = ((hashCell(game.seed ^ 0x2c0d15e5, x, y) & 7) - 3) * 0.018;
              if (band === BAND.WATER) {
                tmpColor.lerp(sandIceC, 0.9);
              } else {
                // Avenue/plaza cells bake a very dark asphalt tint into sandBase, so
                // a gentle lerp left them reading as grey slabs on the snow. 0.9
                // keeps just enough of the base for packed-snow paths.
                tmpColor.lerp(sandSnowC, 0.9).multiplyScalar(1 + dv);
              }
            }
            const rk = sandTrail.resKindAt(x, y);
            if (rk) tmpColor.lerp(resTints[rk], sandTrail.resAmtAt(x, y) * resTintGain[rk] * tune.resGain);
            sandGround.setColorAt(gi, tmpColor);
          }
        }
        if (sandGround.instanceColor) sandGround.instanceColor.needsUpdate = true;
      }

      function updateSandbox() {
        ensureSandStream();
        // Issue #57: the window streams around the CAMERA focus, not the worm
        const fx = Math.round(cam.target.x + cx);
        const fz = Math.round(cam.target.z + cz);
        sandStream.ensure(fx, fz);
        // Performance: 3-cell rebuild hysteresis (SAND_HALF=36 with 7-cell taper
        // gives ample margin, cutting full 5,184-cell window rebuilds by ~70%),
        // plus surgical chronicle check (off-screen milestones skip rebuild).
        const rev = game.chron && typeof game.chron.rev === "function" ? game.chron.rev() : -1;
        const needMove = Math.abs(fx - sandOX) >= 3 || Math.abs(fz - sandOY) >= 3;
        let needChron = false;
        if (rev !== sandRev) {
          sandRev = rev;
          needChron = sandOX === 1e9 || !sandStream.touchedInRect ||
            sandStream.touchedInRect(sandOX - SAND_HALF, sandOY - SAND_HALF, SAND_WIN, SAND_WIN);
        }
        if (needMove || needChron) {
          rebuildSandWindow(fx, fz);
        }
      }

      // Flip arena <-> sandbox visibility. World anchors (sun + shadow camera,
      // horizon, weather volume, sky deck, origin-locked district decor) re-
      // home to the camera focus in sandbox and back to the board in arena.
      function applySandboxMode(on) {
        if (!on) volcanoKit.hide();
        ground.visible = !on;
        walls.visible = !on && game.env.walls === "SOLID";
        decorGroup.visible = !on;
        sandGround.visible = sandBlocks.visible = sandGlow.visible = on;
        // worm#61 district pools stream with the window — visible exactly
        // when the streamed sand world is.
        sandTowers.visible = sandTowerCut.visible = sandCaps.visible = sandStrips.visible = sandWindows.visible = sandPlumes.visible = sandCars.visible = sandPeople.visible = sandCarLights.visible = sandLamps.visible = sandMarks.visible = sandTraffic.visible = sandTrains.visible = sandCables.visible = sandWater.visible = sandGarden.visible = sandGardenGlow.visible = on;
        if (on) {
          ensureSandStream();
          sandOX = 1e9; sandOY = 1e9;   // force a window rebuild on next update
          resetDistrictState();         // stale tower/vent kits die with the old window
        } else {
          sandStream = null; sandSeed = NaN; sandObs = null;
          resetDistrictState();
          // Reset the ambient-cue edge state (issue #62) so re-entering the
          // sandbox never machine-guns a district cue.
          districtIn = null;
          // Hide phase ghosts immediately instead of waiting for the next
          // frame's updatePhaseGhosts to notice sandbox is off.
          for (const g of phasePool) {
            g.core.visible = false; g.wire.visible = false;
            for (const s of g.shards) s.visible = false;
          }
          phaseGhostCount = 0;
          sun.position.set(11, 19, 8);
          sun.target.position.set(0, 0, 0);
          horizon.position.x = 0; horizon.position.z = 0;
          skyClouds.group.position.set(0, 0, 0);
          weatherWX = 0; weatherWZ = 0;
        }
        // District sky deck: skyline backdrop furniture — hidden in sandbox.
        skyClouds.group.visible = !on;
        // Rain volume/count are sandbox-aware — recompute on toggle.
        applyWeatherLook();
      }

      // Worm: instanced body segments + separate head mesh (eyes are children,
      const BODY_MAX = 512;
      const smoothHeadGeo = new THREE.SphereGeometry(0.52, 24, 18);
      const smoothBodyGeo = new THREE.SphereGeometry(0.50, 18, 14);
      const smoothCrestGeo = new THREE.SphereGeometry(0.18, 14, 10);
      const body = new THREE.InstancedMesh(box, matBody, BODY_MAX);
      body.castShadow = true;
      body.receiveShadow = true;
      body.frustumCulled = false;
      body.count = 0;
      scene.add(body);
      const emberSeams = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial({ fog: false }), BODY_MAX * 2);
      emberSeams.visible = false;
      emberSeams.count = 0;
      emberSeams.frustumCulled = false;
      emberSeams.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(emberSeams);

      // Ecosystem NPC pool (worm#67): one instanced mesh shared by the whole
      const NPC_MAX = 160;
      const matNpc = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.08 });
      const npcBody = new THREE.InstancedMesh(box, matNpc, NPC_MAX);
      npcBody.frustumCulled = false;
      npcBody.count = 0;
      scene.add(npcBody);

      const head = new THREE.Mesh(box, matHead);
      head.castShadow = true;
      head.scale.set(0.95, 0.95, 0.95);

      // Dark-scene beacon: rides the head so the worm and nearby food
      // stay readable under eerie fog; intensity 0 unless the scene is dim.
      const headLight = new THREE.PointLight(0xffffff, 0, 10, 1.8);
      scene.add(headLight);
      // EERIE horror beacon: narrow flashlight SpotLight mounted to the
      // head, aimed along the heading with battery flicker — replaces the
      // omnidirectional headLight point glow while brokenCity weather runs.
      const headSpot = new THREE.SpotLight(0xf0e0b8, 0, 17, 0.3, 0.55, 1.5);
      headSpot.castShadow = false;
      scene.add(headSpot, headSpot.target);

      // ---- Phase-through effect (sandbox): pooled hologram ghosts ----------
      const PHASE_MAX = 8, PHASE_SHARDS = 3;
      const phasePool = [];
      const phaseIdx = [];                   // segment indices in phase-zone cells (pooled)
      const phaseFlag = new Uint8Array(BODY_MAX + 128); // per-segment flags for the body loop
      const phaseCells = [];                 // debug: reused {x,y} per phased segment
      const phaseCellObjs = [];
      for (let i = 0; i < PHASE_MAX; i++) phaseCellObjs.push({ x: 0, y: 0 });
      const phaseTintC = new THREE.Color();
      let phaseCfg = sandboxSkin(game.env.theme).phase;
      let phaseGhostCount = 0;
      let phaseClockTs = 0;                 // stutter clock, frozen while paused/game-over
      let phaseSkinKey = "";
      {
        const coreGeo = new THREE.BoxGeometry(1.16, 1.16, 1.16);
        const wireGeo = new THREE.BoxGeometry(1.3, 1.3, 1.3);
        const shardGeo = new THREE.BoxGeometry(0.11, 0.11, 0.11);
        const mkMat = (opacity, wire) => new THREE.MeshBasicMaterial({
          color: 0x22d3ee, transparent: true, opacity,
          wireframe: !!wire, blending: wire ? THREE.NormalBlending : THREE.AdditiveBlending,
          depthWrite: false, fog: false, toneMapped: false,
        });
        for (let g = 0; g < PHASE_MAX; g++) {
          const core = new THREE.Mesh(coreGeo, mkMat(0.4, false));
          const wire = new THREE.Mesh(wireGeo, mkMat(0.7, true));
          core.renderOrder = 3; wire.renderOrder = 4;
          core.visible = wire.visible = false;
          scene.add(core, wire);
          const shards = [];
          for (let s = 0; s < PHASE_SHARDS; s++) {
            const m = new THREE.Mesh(shardGeo, mkMat(0.8, false));
            m.renderOrder = 5;
            m.visible = false;
            scene.add(m);
            shards.push(m);
          }
          phasePool.push({ core, wire, shards });
        }
      }

      function applyPhaseSkinIfNeeded() {
        const key = game.env.theme;
        if (key === phaseSkinKey) return;
        phaseSkinKey = key;
        const ph = sandboxSkin(key).phase;
        for (const g of phasePool) {
          g.core.material.color.set(ph.color);
          g.wire.material.color.set(ph.wire || ph.color);
          for (const s of g.shards) s.material.color.set(ph.shard || ph.color);
        }
      }

      // Phase-zone membership for the frame: fills phaseIdx / phaseFlag /
      // phaseCells (all pooled). Pure world read — safe between frames, so
      // sandboxDebug()/probes always see fresh state.
      function refreshPhaseFlags() {
        phaseCfg = sandboxSkin(game.env.theme).phase;
        phaseTintC.set(phaseCfg.color);
        phaseFlag.fill(0);
        phaseIdx.length = 0;
        phaseCells.length = 0;
        if (!game.sandbox) return;
        // District-aware (worm#61) + architecture-aware (worm#83): the ghosts
        phasingSegments(game.seed, game.worm, phaseIdx, game.chron, game.env.obstacles, game.arch);
        for (let k = 0; k < phaseIdx.length; k++) {
          const i = phaseIdx[k];
          if (i < phaseFlag.length) phaseFlag[i] = 1;
          if (phaseCells.length < PHASE_MAX) {
            const c = phaseCellObjs[phaseCells.length];
            const seg = game.worm[i];
            c.x = seg.x; c.y = seg.y;
            phaseCells.push(c);
          }
        }
      }

      // Animate the pooled ghosts over the phased segments. Call AFTER the
      // worm placement loop so segPos is fresh for this frame.
      function updatePhaseGhosts(ts) {
        applyPhaseSkinIfNeeded();
        const ph = phaseCfg;
        const mode = ph.mode; // glitch | fade | dissolve | ember | rustle | wisp | shatter (issue #63)
        const glitchy = ph.flickerHz > 0;
        // Freeze the 60ms stutter clock while paused/game-over so ghosts hold
        // their last state instead of shimmering on wall-clock time.
        if (!game.paused && !game.gameOver) phaseClockTs = ts;
        const q0 = Math.floor(phaseClockTs / 60);
        phaseGhostCount = 0;
        // Only CYBER ("glitch") and MATRIX ("dissolve") render digital voxel
        // hologram boxes/shards on phased segments. Other themes (GARDEN, etc.)
        // glide cleanly without jarring boxy voxel glitches on the worm.
        const showVoxelPhase = mode === "glitch" || mode === "dissolve";
        for (let g = 0; g < PHASE_MAX; g++) {
          const e = phasePool[g];
          const i = game.sandbox && showVoxelPhase && g < phaseIdx.length ? phaseIdx[g] : -1;
          const sp = i >= 0 ? segPos[i] : null;
          if (i < 0 || !sp) {
            e.core.visible = false; e.wire.visible = false;
            for (const s of e.shards) s.visible = false;
            continue;
          }
          // 60ms digital-stutter quantum: hash-driven flicker, no randomness
          const q = q0;
          const n1 = hashCell(0x9e3779b1, q, i);
          const flick = (n1 % 1000) / 1000;
          const hit = glitchy && flick > 0.9; // occasional hard glitch
          const jit = glitchy ? (flick - 0.5) * 2 * ph.jitter : 0;
          const base = i === 0 ? 1.02 : 0.9; // head shell rides a touch larger
          let sc = base * (1 + jit + (hit ? 0.22 : 0));
          const jx = hit ? (((n1 >>> 8) % 7) - 3) * 0.035 : 0;
          const jz = hit ? (((n1 >>> 12) % 7) - 3) * 0.035 : 0;
          // Issue #63 per-theme core treatments: every rhythm is a hash of
          // the same 60ms quantum — no Math.random, no allocation.
          let coreOpacity = ph.coreOpacity * (glitchy ? 0.55 + 0.45 * flick : 1);
          let swayX = 0, swayZ = 0, rise = 0;
          if (mode === "dissolve") {
            // MATRIX digital-code dissolve: quantized brightness bands sweep
            // the core like a code-rain scanline.
            coreOpacity *= 0.35 + 0.65 * (Math.floor(flick * 4) / 3);
          } else if (mode === "ember") {
            // VOLCANO molten embers: slow warm pulse + breathing scale.
            coreOpacity = ph.coreOpacity * (0.72 + 0.28 * flick);
            sc *= 1 + 0.05 * flick;
          } else if (mode === "rustle") {
            // GARDEN leaf-rustle: the core sways on a slow 4-quantum breeze.
            const ns = hashCell(0x3d9a4c1f, q >> 2, i);
            swayX = (((ns % 100) / 100) - 0.5) * 0.1;
            swayZ = ((((ns >>> 7) % 100) / 100) - 0.5) * 0.1;
          } else if (mode === "wisp") {
            // HALLOWEEN spectral wisps: the core drifts up and fades out.
            rise = (q % 10) / 10;
            coreOpacity = ph.coreOpacity * (1 - rise * 0.55);
            sc *= 1 - rise * 0.18;
          }
          // "shatter" (ARCTIC) rides the glitchy stutter base (flickerHz > 0):
          const ghostY = (i === 0 ? 0.475 : 0.42) + sp.y + rise * 0.3;
          e.core.visible = true;
          e.core.position.set(sp.x + jx + swayX, ghostY, sp.z + jz + swayZ);
          e.core.scale.set(sc, sc, sc);
          e.core.material.opacity = coreOpacity;
          e.wire.visible = ph.wireOpacity > 0;
          e.wire.position.set(sp.x + jx + swayX, ghostY, sp.z + jz + swayZ);
          e.wire.scale.set(sc * 1.05, sc * 1.05, sc * 1.05);
          e.wire.rotation.y = glitchy ? (q % 6) * 0.09 : 0; // scanline shimmer spin
          e.wire.material.opacity = ph.wireOpacity * (glitchy ? (hit ? 0.3 : 0.6 + 0.4 * flick) : 1);
          // Voxel shards: per-mode motion (issue #63), all at heights relative
          // to the segment's ground; glitch/fade keep the old scatter orbit.
          for (let s = 0; s < e.shards.length; s++) {
            const m = e.shards[s];
            if (ph.shards > s) {
              const n2 = hashCell(0x5f3a7c11, q * 3 + s, i);
              const ang = ((n2 % 360) / 360) * Math.PI * 2 + q * 0.13;
              const rad = 0.4 + ((n2 >>> 9) % 100) / 100 * 0.55 + (hit ? 0.35 : 0);
              m.visible = true;
              if (mode === "dissolve") {
                // Digital-code rain: shards fall past the segment in
                // quantized steps, fading with depth.
                const depth = (q * 2 + s * 5 + (n2 % 7)) % 12;
                m.position.set(sp.x + Math.cos(ang) * rad * 0.45, sp.y + 0.9 - depth * 0.085, sp.z + Math.sin(ang) * rad * 0.45);
                m.scale.setScalar(0.55 + ((n2 >>> 5) % 100) / 130);
                m.material.opacity = 0.75 * (1 - depth / 16);
              } else if (mode === "ember") {
                // Molten embers: buoyant shards rise, widen and cool with height.
                const climb = (q + s * 4 + (n2 % 5)) % 10;
                const er = rad * (0.5 + climb * 0.06);
                m.position.set(sp.x + Math.cos(ang) * er, sp.y + 0.12 + climb * 0.095, sp.z + Math.sin(ang) * er);
                m.scale.setScalar(0.5 + ((n2 >>> 5) % 100) / 160);
                m.material.opacity = 0.8 * (1 - climb / 13);
              } else if (mode === "rustle") {
                // Leaf-rustle / grass-part: low shards sway on the breeze and
                // part outward around the segment, like grass bending aside.
                const part = 0.3 + ((q % 6) / 6) * 0.3 + ((n2 >>> 9) % 100) / 250;
                const wob = Math.sin(q * 0.35 + s * 2.1) * 0.1;
                m.position.set(sp.x + Math.cos(ang) * (part + wob), sp.y + 0.1 + ((n2 >>> 17) % 100) / 400, sp.z + Math.sin(ang) * (part + wob));
                m.scale.setScalar(0.45 + ((n2 >>> 5) % 100) / 150);
                m.material.opacity = 0.5 + 0.3 * flick;
              } else if (mode === "wisp") {
                // Spectral wisps: a couple of pale motes drifting up, wandering.
                const climb = (q + s * 6 + (n2 % 9)) % 12;
                const wr = 0.18 + climb * 0.02;
                const wand = Math.sin(q * 0.21 + s * 1.7) * 0.12;
                m.position.set(sp.x + Math.cos(ang) * wr + wand, sp.y + 0.25 + climb * 0.075, sp.z + Math.sin(ang) * wr);
                m.scale.setScalar(0.35 + ((n2 >>> 5) % 100) / 220);
                m.material.opacity = 0.55 * (1 - climb / 16);
              } else if (mode === "shatter") {
                // Frost shatter: crisp shards burst outward in expanding rings.
                const ring = (q % 5) / 5;
                const br = 0.3 + ring * 0.8 + ((n2 >>> 9) % 100) / 220;
                m.position.set(sp.x + Math.cos(ang + ring * 0.5) * br, sp.y + 0.28 + ((n2 >>> 17) % 100) / 260 + ring * 0.12, sp.z + Math.sin(ang + ring * 0.5) * br);
                m.scale.setScalar(0.5 + ((n2 >>> 5) % 100) / 140);
                m.material.opacity = flick > 0.5 ? 0.85 : 0.4; // hard crystal flicker
              } else {
                // glitch/fade: voxel-shard scatter trailing off the segment.
                m.position.set(sp.x + Math.cos(ang) * rad, sp.y + 0.3 + ((n2 >>> 17) % 100) / 100 * 0.55, sp.z + Math.sin(ang) * rad);
                m.scale.setScalar(0.7 + ((n2 >>> 5) % 100) / 90);
                m.material.opacity = 0.45 + 0.55 * flick;
              }
            } else m.visible = false;
          }
          phaseGhostCount++;
        }
      }

      // Expressive pixel face: sclera + pupils that track the nearest fruit,
      // periodic blinks, a chew cycle while eating, and a dizzy dead face.
      // Everything is boxes, so it stays chunky-pixel at any zoom.
      const matSclera = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
      const matPupil = new THREE.MeshBasicMaterial({ color: 0x0f172a });
      const matMouth = new THREE.MeshBasicMaterial({ color: 0x0f172a });
      const scleraGeo = new THREE.BoxGeometry(0.21, 0.23, 0.08);
      const pupilGeo = new THREE.BoxGeometry(0.09, 0.09, 0.06);
      const mouthGeo = new THREE.BoxGeometry(0.2, 0.07, 0.07);
      const face = new THREE.Group();
      face.position.set(0, 0.1, 0.46);
      head.add(face);
      const eyes = [];
      for (const side of [-1, 1]) {
        const g = new THREE.Group();
        g.position.set(0.22 * side, 0.06, 0);
        const sclera = new THREE.Mesh(scleraGeo, matSclera);
        const pupil = new THREE.Mesh(pupilGeo, matPupil);
        pupil.position.set(0, 0, 0.05);
        g.add(sclera, pupil);
        face.add(g);
        eyes.push({ g, pupil });
      }
      const mouth = new THREE.Mesh(mouthGeo, matMouth);
      mouth.position.set(0, -0.18, 0.02);
      face.add(mouth);
      let blinkAt = 2500, blinkUntil = 0, chewUntil = 0, deadUntil = 0;
      // EERIE animatronic pass: asymmetric eye twitches + jerky mechanical
      // head-twitch snaps (rapid tiny yaw/roll, instant back to baseline).
      let twitchAt = 0, twitchUntil = 0, twitchSide = 1;
      let headTwitchAt = 0, headTwitchUntil = 0, headTwitchYaw = 0, headTwitchRoll = 0;
      // Tarnished/bruised shell + sickly glow tints (preallocated; the hot
      // path only copies/lerps). Stepped-hash helper for wiring flicker.
      const EERIE_HEAD_MUD = new THREE.Color("#3f3a30");
      const EERIE_BODY_MUD = new THREE.Color("#4a4238");
      const EERIE_SICK_GLOW = new THREE.Color("#93a583");
      const eerieHash = (n) => {
        const h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
        return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
      };
      scene.add(head);

      const APPLE_MAX = 16;
      // Fruit rendering: one InstancedMesh per color role, sized to the
      // worst-case part count of any FRUIT_SHAPES entry times the food cap.
      const matAppleLite = new THREE.MeshStandardMaterial({ roughness: 0.2, metalness: 0.05, emissiveIntensity: 0.35 });
      const matStem = new THREE.MeshStandardMaterial({ color: 0x7c4a21, roughness: 0.9 });
      // Apple-stem material kept separate from matStem (pumpkin head) so the
      // fruit haze treatment never touches the worm (Dusk: fruit only).
      const matAppleStem = new THREE.MeshStandardMaterial({ color: 0x7c4a21, roughness: 0.9 });
      const matLeaf = new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.6 });
      const matGold = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.25, metalness: 0.35, emissive: 0xb45309, emissiveIntensity: 0.4 });
      const matChrome = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.28, metalness: 0.7 });

      // Pumpkin stem: rides the head, visible only for headStyle "pumpkin".
      const pumpkinStem = new THREE.Mesh(box, matStem);
      pumpkinStem.scale.set(0.13, 0.2, 0.13);
      pumpkinStem.position.set(0, 0.52, 0);
      pumpkinStem.visible = false;
      head.add(pumpkinStem);
      // Koi-spirit crown crest: rides the smooth rounded head (wormStyle === "smooth").
      const matKoiCrest = new THREE.MeshStandardMaterial({ color: "#e85d4a", roughness: 0.30, metalness: 0.05 });
      const koiCrest = new THREE.Mesh(smoothCrestGeo, matKoiCrest);
      koiCrest.scale.set(1.15, 0.34, 1.38);
      koiCrest.position.set(0, 0.45, 0.06);
      koiCrest.visible = false;
      head.add(koiCrest);
      const KOI_MARK_C = new THREE.Color("#e85d4a");
      const KOI_CREAM_C = new THREE.Color("#f6eee0");
      const roleMeshes = {};
      for (const [role, mat] of Object.entries({ food: matApple, lite: matAppleLite, stem: matAppleStem, leaf: matLeaf, gold: matGold, chrome: matChrome })) {
        let maxParts = 1;
        for (const shape of Object.values(FRUIT_SHAPES)) {
          let n = 0;
          for (const part of shape) if (part[6] === role) n++;
          if (n > maxParts) maxParts = n;
        }
        const m = new THREE.InstancedMesh(box, mat, maxParts * APPLE_MAX);
        m.castShadow = true;
        m.frustumCulled = false;
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.count = 0;
        scene.add(m);
        roleMeshes[role] = m;
      }

      // Additive glow sprites = bloom-style apple halo (cheap on an iGPU vs
      // full post-processing chains).
      const glowTex = makeGlowTexture(THREE);
      const glowMat = new THREE.SpriteMaterial({
        map: glowTex, color: 0xf43f5e, blending: THREE.AdditiveBlending,
        depthWrite: false, transparent: true, opacity: 0.5,
      });
      const glows = [];
      for (let i = 0; i < APPLE_MAX; i++) {
        const s = new THREE.Sprite(glowMat);
        s.visible = false;
        s.scale.set(1.7, 1.7, 1);
        scene.add(s);
        glows.push(s);
      }

      // Tornado-fruit interaction (pooled). A twister near a fruit shakes it
      const FRUIT_SHAKE_R = 3.5, FRUIT_CARRY_R = 2.2, FRUIT_CARRY_MAX = 12;
      const carryState = Array.from({ length: FRUIT_CARRY_MAX }, () => ({
        on: false, food: null, tw: null, t: 0, dur: 0, ang: 0, R: 0,
      }));
      function startCarry(f, tw, fx, fz, d) {
        for (const c of carryState) {
          if (c.on) continue;
          c.on = true; c.food = f; c.tw = tw; c.t = 0;
          c.dur = 2.1 + Math.random() * 1.3;
          c.ang = Math.atan2(fz - tw.z, fx - tw.x);
          c.R = Math.max(0.9, d);
          return c;
        }
        return null;
      }
      function dropCarried(c, tw) {
        const f = c.food;
        let wx = tw.x, wz = tw.z;
        const headW = segPos[0];
        if (headW && game.sandbox) {
          for (let t = 0; t < 24; t++) {
            const ang = Math.random() * Math.PI * 2;
            const r = 3 + Math.random() * 9;
            const gx = Math.round(headW.x + Math.cos(ang) * r + cx);
            const gy = Math.round(headW.z + Math.sin(ang) * r + cz);
            if (cellBlocked(game.seed, gx, gy, game.chron, game.env.obstacles, game.arch)) continue;
            wx = gx - cx; wz = gy - cz;
            break;
          }
        }
        f.x = Math.round(wx + cx);
        f.y = Math.round(wz + cz);
        c.on = false; c.food = null;
      }

      // Voxel-dust particle pool (eat + death bursts). Dead slots render at
      // scale 0 so the instance count stays constant.
      const DUST_MAX = 240;
      const dust = new THREE.InstancedMesh(box, matDust, DUST_MAX);
      dust.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      dust.frustumCulled = false;
      scene.add(dust);
      const dustState = [];
      for (let i = 0; i < DUST_MAX; i++) {
        dustState.push({ alive: false, x: 0, y: -10, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, size: 0.12 });
        dummy.position.set(0, -10, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        dust.setMatrixAt(i, dummy.matrix);
        dust.setColorAt(i, tmpColor.set("#ffffff"));
      }
      dust.instanceMatrix.needsUpdate = true;
      let dustCursor = 0;
      let dustDirty = false;

      // Ambient atmosphere motes; behavior + color depend on the theme.
      const MOTE_MAX = 48;
      const motes = new THREE.InstancedMesh(box, matMote, MOTE_MAX);
      motes.frustumCulled = false;
      scene.add(motes);
      const moteState = [];
      for (let i = 0; i < MOTE_MAX; i++) {
        moteState.push({
          x: (Math.random() - 0.5) * COLS, y: 0.3 + Math.random() * 5, z: (Math.random() - 0.5) * ROWS,
          vx: (Math.random() - 0.5) * 0.4, vy: 0.2 + Math.random() * 0.3, vz: (Math.random() - 0.5) * 0.4,
          phase: Math.random() * Math.PI * 2, scale: 0.05 + Math.random() * 0.06,
        });
      }
      let moteMode = "drift";

      // Weather presentation layer: the multi-layer voxel particle rig lives
      let flashChance = 0, weatherFlash = 0, nextFlashAt = 0, lightMul = 1, fillMul = 1, wetFillI = 0;
      // Snow kick-up tracker (worm#60 Layer C): last head position sampled
      // for churn bursts; NaN = not seeded yet / weather not snowing.
      let kickX = NaN, kickZ = 0;
      // EERIE emergency strobe: rare deep-crimson wash timer (brokenCity only).
      let strobeOn = false, strobeEnv = 0, nextStrobeAt = 0;
      // Vegas lit-snow pockets (SNOW/SNOWSTORM, CYBER): localized hotspots at
      const POCKET_SPOTS = [[5.5, -20.2], [0, -10.9], [-11, -16.2]]; // avenue at the torii, portal cross street, tallest-tower base (east side, clear footprint)
      const POCKET_PER = 54;
      const POCKET_H = 5.2;   // cone height
      const POCKET_R = 1.5;   // cone top radius (narrows to 0.3 at the base)
      const matPocketCone = new THREE.MeshBasicMaterial({ color: 0xcfe6ff, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false });
      const matPocketFlake = new THREE.MeshBasicMaterial({ color: 0xeaf5ff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      const pocketGroup = new THREE.Group();
      pocketGroup.visible = false;
      scene.add(pocketGroup);
      const pocketConeGeo = new THREE.CylinderGeometry(POCKET_R, 0.3, POCKET_H, 14, 1, true);
      for (const [px, pz] of POCKET_SPOTS) {
        const cone = new THREE.Mesh(pocketConeGeo, matPocketCone);
        cone.position.set(px, POCKET_H / 2 - 0.4, pz);
        pocketGroup.add(cone);
      }
      const pocketFlakes = new THREE.InstancedMesh(box, matPocketFlake, POCKET_SPOTS.length * POCKET_PER);
      pocketFlakes.frustumCulled = false;
      pocketFlakes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      pocketGroup.add(pocketFlakes);
      const pocketState = [];
      {
        // Seed matrices off-screen at zero scale: a stray visibility toggle
        // can never show unit cubes at the origin.
        dummy.position.set(0, -50, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.001, 0.001, 0.001);
        dummy.updateMatrix();
        for (let p = 0; p < POCKET_SPOTS.length; p++) {
          for (let i = 0; i < POCKET_PER; i++) {
            pocketFlakes.setMatrixAt(p * POCKET_PER + i, dummy.matrix);
            pocketState.push({
              p, a: Math.random() * Math.PI * 2, rf: Math.sqrt(Math.random()) * 0.85,
              y: 0.2 + Math.random() * (POCKET_H - 0.8),
              v: 1.5 + Math.random() * 1.3, s: 0.05 + Math.random() * 0.04,
              ph: Math.random() * Math.PI * 2,
            });
          }
        }
        pocketFlakes.instanceMatrix.needsUpdate = true;
      }
      // Weather/mote volume origin (world x/z): 0 in the arena; follows the
      // head in sandbox so motes stream with the worm instead of being left
      // behind over the void. Rain rides cam.target (follows the head).
      let weatherWX = 0, weatherWZ = 0;
      let appliedWeather = "";
      let baseFog = 0.016, curAtm = null;
      const vignetteEl = document.getElementById("weather-vignette");

      // Surface response per residue kind: the WETFOG wet-haze treatment
      const RESIDUE_SHEEN = {
        wet:    { rough: 0.30, metal: 0.35, horizon: 0.45, hMetal: 0.25, decor: 0.35, fill: "#9fc9e8", fillI: 0.34 },
        lava:   { rough: 0.38, metal: 0.28, horizon: 0.50, hMetal: 0.20, decor: 0.42, emissive: "#ff6a2a", eIntensity: 0.15, fill: "#ff8a4c", fillI: 0.26 },
        snow:   { rough: 0.58, metal: 0.10, horizon: 0.70, hMetal: 0.06, decor: 0.62, emissive: "#dce9f7", eIntensity: 0.11, fill: "#e8f2fc", fillI: 0.50 },
        // Blizzard-strength snow: stronger white lift on ground/horizon/decor
        // so the whole town — not just the playable tiles — reads snow-covered.
        blizzard: { rough: 0.50, metal: 0.08, horizon: 0.82, hMetal: 0.04, decor: 0.70, emissive: "#e6f0fa", eIntensity: 0.22, fill: "#eef6ff", fillI: 0.62 },
        ash:    { rough: 0.72, metal: 0.04, horizon: 0.85, hMetal: 0.02, decor: 0.75, fill: "#b9c4d4", fillI: 0.14 },
        petals: { rough: 0.60, metal: 0.06, horizon: 0.72, hMetal: 0.04, decor: 0.64, emissive: "#f472b6", eIntensity: 0.14, fill: "#f9a8d4", fillI: 0.42 },
        gardenPetals: { rough: 0.72, metal: 0.04, horizon: 0.82, hMetal: 0.02, decor: 0.72, fill: "#f9a8d4", fillI: 0.28 },
        aurora: { rough: 0.46, metal: 0.20, horizon: 0.58, hMetal: 0.14, decor: 0.46, emissive: "#0e3b52", eIntensity: 0.10, fill: "#22d3ee", fillI: 0.28 },
        fireflies: { rough: 0.48, metal: 0.18, horizon: 0.62, hMetal: 0.10, decor: 0.52, emissive: "#164e63", eIntensity: 0.14, fill: "#fde047", fillI: 0.32 },
        gardenFireflies: { rough: 0.56, metal: 0.12, horizon: 0.72, hMetal: 0.06, decor: 0.62, emissive: "#1b2e1e", eIntensity: 0.06, fill: "#fbbf24", fillI: 0.38 },
        ember:  { rough: 0.44, metal: 0.22, horizon: 0.54, hMetal: 0.16, decor: 0.46, emissive: "#9a3412", eIntensity: 0.24, fill: "#fb923c", fillI: 0.48 },
        meteor: { rough: 0.44, metal: 0.24, horizon: 0.54, hMetal: 0.16, decor: 0.46, emissive: "#164e63", eIntensity: 0.14, fill: "#22d3ee", fillI: 0.36 },
        // worm#220 GARDEN jade-meteor sheen: the same wet-impact treatment as
        // the neon meteor residue, recolored to emerald/jade so a meteor night
        // in the garden never reads cyan/magenta on the ground.
        gardenMeteor: { rough: 0.46, metal: 0.20, horizon: 0.56, hMetal: 0.14, decor: 0.50, emissive: "#123527", eIntensity: 0.12, fill: "#34d399", fillI: 0.34 },
        // ARCTIC ice-meteor sheen: cold cyan rim light around embedded blue rocks.
        arcticMeteor: { rough: 0.44, metal: 0.22, horizon: 0.56, hMetal: 0.14, decor: 0.48, emissive: "#0c4a6e", eIntensity: 0.14, fill: "#7dd3fc", fillI: 0.38 },
      };
      // Preallocated scratch colors for per-frame weather breathing (zero allocs)
      const dynColA = new THREE.Color(), dynColB = new THREE.Color(), dynColMix = new THREE.Color();

      function applyWeatherLook() {
        const w = effectiveWeather(game.env.theme, game.env.weather);
        appliedWeather = game.env.weather;
        // Precipitation pools are configured by the weatherfx rig on its own
        // weather/tuner diff (worm#60) — no renderer-side rain state.
        scene.fog.density = baseFog * (w.fogMul || 1);
        if (tune.fogDensity != null) scene.fog.density = tune.fogDensity;
        flashChance = w.flash ? 1 : 0;
        if (!flashChance) weatherFlash = 0;
        if (vignetteEl) {
          vignetteEl.style.opacity = String(w.vignette || 0);
          // Horror overlay layer: heavier claustrophobic vignette + faint CRT
          // scanlines with irregular steps() brownout flicker (CSS-only dread
          // pulse). The class is removed the instant the weather leaves.
          vignetteEl.classList.toggle("dread", !!w.brokenCity);
        }
        // FOG (dark): dim the light rig so the heavy murk reads oppressive;
        lightMul = w.lightMul != null ? w.lightMul : (w.dark ? 0.5 : (w.bright ? 1.35 : 1));
        fillMul = w.lightMul != null ? w.lightMul : 1;
        strobeOn = !!w.brokenCity;
        strobeEnv = 0;
        nextStrobeAt = 0;
        // Surface treatment (sheen): data-driven per residue kind from
        const sd = w.sheen ? RESIDUE_SHEEN.wet
          : w.blizzard ? RESIDUE_SHEEN.blizzard
          : w.sheenKey ? RESIDUE_SHEEN[w.sheenKey]
          : w.residue ? RESIDUE_SHEEN[w.residue] : undefined;
        // Carry fill: cool (or residue-tinted) light from the side AWAY from
        // the theme's neon district so the wet treatment carries on the far
        // side of the arena too (Dusk: emphasize the non-magenta parts).
        wetFillI = sd && sd.fillI ? sd.fillI : 0;
        // Reset to the light's build-time color when the residue treatment
        // goes away — intensity 0 hides it, but the state must spring back.
        wetFill.color.set(sd && sd.fill ? sd.fill : "#9fc9e8");
        matGround.roughness = sd ? sd.rough : 0.92;
        matGround.metalness = sd ? sd.metal : 0.02;
        matHorizon.roughness = sd ? sd.horizon : 1;
        matHorizon.metalness = sd ? sd.hMetal : 0;
        for (const m of decorMats) m.roughness = sd ? sd.decor : 0.85;
        // Sandbox terrain gets the same wet response as the arena ground.
        matSand.roughness = sd ? sd.rough : 0.9;
        matSand.metalness = sd ? sd.metal : 0.05;
        // Registry decorFog (EERIE) lets distance fog reach the decor so far
        // towers loom as silhouettes; SNOW/SNOWSTORM keep it off so the
        // skyline stays sharp against the black night.
        applyDecorFog(tune.decorFog != null ? tune.decorFog : !!w.decorFog);
        if (sd && sd.emissive) {
          matGround.emissive.set(sd.emissive);
          matGround.emissiveIntensity = sd.eIntensity;
          matHorizon.emissive.set(sd.emissive);
          matHorizon.emissiveIntensity = sd.eIntensity * 0.6;
          matSand.emissive.set(sd.emissive);
          matSand.emissiveIntensity = sd.eIntensity * 0.75;
        } else {
          matGround.emissive.set(0x000000);
          matGround.emissiveIntensity = 1;
          matHorizon.emissive.set(0x000000);
          matHorizon.emissiveIntensity = 1;
          matSand.emissive.set(0x000000);
          matSand.emissiveIntensity = 1;
        }
        // Rooftop cap emissive (resets cleanly to 0 when leaving cover weather)
        if (w.capEmissive) {
          matCap.emissive.set(w.capEmissive);
          matCap.emissiveIntensity = w.capEmissiveI || 0.16;
        } else {
          matCap.emissive.set(0x000000);
          matCap.emissiveIntensity = 0;
        }
        // Refresh Sandbox rooftop caps immediately when weather changes
        if (game.sandbox && (towerCount > 0 || structSlotCount > 0)) writeTowerKits();
        // Weather-only change (theme untouched): re-apply scene colors so the
        // registry tint blend rides on top of the current theme/mood colors.
        if (curAtm) applySceneColors(livePal, curAtm);
        // worm#55: the garden ground re-shades on weather change (rake rows /
        if (game.env.theme === "GARDEN") {
          if (game.sandbox) shadeSandFloor();
          matWater.roughness = sd ? 0.08 : 0.18;
          matWater.metalness = sd ? 0.45 : 0.35;
        }
        updateCreatureGlow();
      }

      let creatureGlow = false;
      let wormEerie = false;    // animatronic horror pass active (brokenCity)
      // Fruit-only haze treatment: residue/fog weather lifts the pickups so
      // they read as outlined shapes instead of vanishing (Dusk: "fog shouldn't
      // make things disappear"). The worm keeps its own glow rules.
      let fruitHaze = false;
      // The palette/emissions currently on screen: theme colors, or a mood
      // blend while reactive events hold. updateCreatureGlow reads this so
      // worm/food emissives follow the morph instead of fighting it.
      let livePal = THEME_PALETTES.CYBER;
      // Base emissive intensities, set by updateCreatureGlow on theme/weather
      const glowBase = { head: 0.1, body: 0.05, apple: 0.55, lite: 0.35, light: 0 };

      // Dark-scene glow: eerie fog / night themes lift emissive on the worm and
      // food and ignite a head beacon so pickups stay readable; halos render
      // through fog as pickup beacons when the scene is dim.
      function updateCreatureGlow() {
        const pal = livePal;
        const w = effectiveWeather(game.env.theme, game.env.weather);
        const smoothWorm = wormStyleOf(game.env.theme) === "smooth";
        creatureGlow = !!(curAtm && curAtm.glow) || !!w.dim || !!w.dark;
        // Any residue weather or heavy fog gets the fruit-only readability
        // treatment; creatureGlow (eerie/dark) already covers its own case.
        fruitHaze = !creatureGlow && (!!w.residue || (w.fogMul || 1) >= 1.5);
        const wetSheen = w.residue === "wet" || w.residue === "lava";
        const pumpkin = (THEME_REGISTRY[game.env.theme] || {}).headStyle === "pumpkin";
        // Animatronic horror pass (brokenCity): tarnished bruised shell,
        wormEerie = !!w.brokenCity;
        matSclera.color.set(wormEerie ? "#070907" : "#f8fafc");
        matPupil.color.set(wormEerie ? "#dce8c8" : "#0f172a");
        matMouth.color.set(wormEerie ? "#040504" : "#0f172a");
        matBody.roughness = wormEerie ? 0.88 : (smoothWorm ? 0.30 : 0.5);
        matBody.metalness = wormEerie ? 0.3 : (smoothWorm ? 0.06 : 0.08);
        matHead.roughness = wormEerie ? 0.9 : (smoothWorm ? 0.24 : 0.35);
        matHead.metalness = wormEerie ? 0.28 : (smoothWorm ? 0.06 : 0.1);
        matHead.color.set(pal.head);
        if (wormEerie) matHead.color.lerp(EERIE_HEAD_MUD, 0.78);
        matHead.emissive.set(pumpkin ? "#fb923c" : pal.head);
        if (wormEerie && !pumpkin) matHead.emissive.lerp(EERIE_SICK_GLOW, 0.85);
        // The pass crushes the friendly glow so the town reads dead; the
        // spine wiring + flashlight beam carry readability instead.
        const glowLift = wormEerie ? 0.32 : 1;
        glowBase.head = (pumpkin ? (creatureGlow ? 2.4 : 1.6) : (creatureGlow ? 1.8 : (w.blizzard ? 0.4 : 0.1))) * glowLift;
        matHead.emissiveIntensity = glowBase.head;
        matBody.emissive.set(pal.body);
        if (wormEerie) matBody.emissive.lerp(EERIE_SICK_GLOW, 0.8);
        // Blizzard whiteout: a subtle emissive rim keeps the worm readable
        // against the washed-out scene (food already rides fruitHaze).
        glowBase.body = (creatureGlow ? 0.85 : (w.blizzard ? 0.3 : 0.05)) * glowLift;
        matBody.emissiveIntensity = glowBase.body;
        // Dream-event fruit morph (worm#67): glowMul scales fruit emissives —
        const fruitGlowMul = (game.dream && game.dream.fruit && game.dream.fruit.glowMul) || 1;
        glowBase.apple = (creatureGlow ? 1.7 : (fruitHaze ? 1.35 : 0.55)) * fruitGlowMul;
        matApple.emissiveIntensity = glowBase.apple;
        glowBase.lite = (creatureGlow ? 1.15 : (fruitHaze ? 0.85 : 0.35)) * fruitGlowMul;
        matAppleLite.emissiveIntensity = glowBase.lite;
        matGold.emissiveIntensity = (creatureGlow ? 1.2 : (fruitHaze ? 0.9 : 0.4)) * fruitGlowMul;
        headLight.color.set(pal.head);
        // EERIE: the omnidirectional beacon becomes a very dim close rim —
        // the narrow headSpot flashlight cuts the beam through the dark.
        glowBase.light = creatureGlow ? (wormEerie ? 2.2 : 14) : 0;
        headLight.intensity = glowBase.light;
        // Wet-sheen response on the fruit — same lighting trick as the
        // buildings: glossier + more metallic so the carry fill and storm
        // flashes reflect off them and read wet. Snow/petals/ash stay dry.
        const wetFruit = fruitHaze && wetSheen;
        matApple.roughness = wetFruit ? 0.06 : 0.15;
        matApple.metalness = wetFruit ? 0.38 : 0.05;
        matAppleLite.roughness = wetFruit ? 0.09 : 0.2;
        matAppleLite.metalness = wetFruit ? 0.3 : 0.05;
        // Whiteout legibility: the worm punches through blizzard fog (food
        // already does via fruitHaze) so gameplay pieces stay readable.
        const wormFog = !creatureGlow && !w.blizzard;
        const fruitFog = !(creatureGlow || fruitHaze);
        if (glowMat.fog !== fruitFog) { glowMat.fog = fruitFog; glowMat.needsUpdate = true; }
        // Worm keeps the eerie-fog punch-through only; fruit additionally
        // punches through haze weather so its silhouette stays readable.
        for (const m of [matHead, matBody, matSclera, matPupil, matMouth]) {
          if (m.fog !== wormFog) { m.fog = wormFog; m.needsUpdate = true; }
        }
        for (const m of [matApple, matAppleLite, matAppleStem, matLeaf, matGold]) {
          if (m.fog !== fruitFog) { m.fog = fruitFog; m.needsUpdate = true; }
        }
      }

      // Pocket flakes: fall inside the cone funnel, converging inward as the
      // cone narrows toward the street; recycle at the top. Cones breathe on a
      // slow shared shimmer. Allocation-free (shared dummy, no literals).
      function updatePockets(dt, ts) {
        const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
        // Pocket cones are city-landmark lighting: hide them with the district
        const nearOrigin = !game.sandbox || !game.worm.length ||
          Math.hypot(game.worm[0].x - cx, game.worm[0].y - cz) < 40;
        const on = !!w.pockets && game.env.theme === "CYBER" && nearOrigin;
        if (pocketGroup.visible !== on) pocketGroup.visible = on;
        if (!on) return;
        const n = pocketState.length;
        for (let i = 0; i < n; i++) {
          const p = pocketState[i];
          p.y -= p.v * dt;
          if (p.y < 0.15) {
            p.y = POCKET_H - 0.5 - Math.random() * 1.1;
            p.a = Math.random() * Math.PI * 2;
            p.rf = Math.sqrt(Math.random()) * 0.85;
          }
          const spot = POCKET_SPOTS[p.p];
          const rr = (0.3 + (POCKET_R - 0.3) * (p.y / POCKET_H)) * p.rf;
          dummy.position.set(
            spot[0] + Math.cos(p.a) * rr + Math.sin(ts * 0.0021 + p.ph) * 0.06,
            p.y,
            spot[1] + Math.sin(p.a) * rr + Math.cos(ts * 0.0017 + p.ph) * 0.06);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(p.s, p.s, p.s);
          dummy.updateMatrix();
          pocketFlakes.setMatrixAt(i, dummy.matrix);
        }
        pocketFlakes.instanceMatrix.needsUpdate = true;
        matPocketCone.opacity = 0.09 + 0.025 * Math.sin(ts * 0.0013);
      }

      // Isometric-style orbit camera: fixed azimuth/elevation, smooth follow on
      // the worm head, decaying shake on death, drag to orbit, dbl-click reset.
      const cam = {
        az: THREE.MathUtils.degToRad(38), el: THREE.MathUtils.degToRad(41),
        dist: 23, target: new THREE.Vector3(0, 0.4, 0), headYaw: Math.PI / 2,
      };
      // worm#199: damped band-limited shake (ui/src/camera-shake.js) replaces
      // the old per-frame white-noise cam.shake. Strictly visual — the sim
      // never sees it; reduced motion is gated per frame in applyCameraPose.
      const camShake = createCameraShake();
      const DEFAULT_AZ = cam.az, DEFAULT_EL = cam.el, DEFAULT_DIST = cam.dist;
      // User orbit elevation band (rad). One source of truth: the pointer
      const CAM_EL_MIN = 0.32, CAM_EL_MAX = 1.25;

      // Camera ownership (worm#120): one owner per frame, tracked by the
      const camOwner = createCameraOwner();
      let lastCamTheme = game.env.theme;
      const focusActive = () => camOwner.focusActive(performance.now());

      // Observe session (worm#122): one fresh seeded shot-planner session per
      const observeSession = createObserveSession(() => ({
        elMin: CAM_EL_MIN,
        elMax: CAM_EL_MAX,
        ...observeFrameOpts(game.env.theme),
      }));
      const reducedMql = typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

      // Event-motivated follow (worm#125, A6): a bounded, expiring,
      const storyFollow = createStoryFollow();
      // Loaded-site watch (worm#192, H7): a bounded loaded-site candidate per
      // active flagship, published only on LIVE confirmed changes. Fed the
      // same confirmed landmark poses the site rigs consume — read-only, no
      // new polling, no writes, no clock advancement. First contact, feed
      // gaps and resets are history, never news.
      const siteWatch = createSiteWatch();
      /**
       * @typedef {Object} StoryEpisode
       * @property {string} subjectId planner candidate id of the motivated subject
       * @property {string} kind "weather"
       * @property {string | null} weather
       * @property {number} ax anchor cell x (grid space, from the offer)
       * @property {number} ay anchor cell y
       * @property {string} worldKey world identity at grant time
       * @property {number} grantedAt performance.now() at grant
       * @property {boolean} applied true once the planner's selection resolved to the subject
       */
      /** @type {StoryEpisode | null} */
      let storyEpisode = null;
      // Episode bound: the worst-case wait to the next selection boundary is
      // hold+arc+quiet+arc ≈ 34 s; 40 s covers it with margin so an
      // un-filmed story can never linger.
      const STORY_EPISODE_MS = 40_000;
      function storyWorldKey() {
        return `${game.seed}|${game.env.theme}|${game.sandbox === true ? 1 : 0}`;
      }
      /** Streamed-window gate (sandbox only): never frame unloaded chunks. */
      function storyInWindow(gx, gy) {
        if (!Number.isFinite(gx) || !Number.isFinite(gy)) return false;
        if (sandOX === 1e9 || sandOY === 1e9) return false; // nothing loaded yet
        return Math.abs(gx - sandOX) <= SAND_HALF && Math.abs(gy - sandOY) <= SAND_HALF;
      }
      function storyFrontWeather() {
        const d = game.director;
        if (!d || typeof d.snapshot !== "function") return null;
        const f = d.snapshot().activeFront;
        return f && typeof f.weather === "string" ? f.weather : null;
      }
      /** Is the episode's subject still live (and filmable) right now? */
      function storySubjectLive(ep) {
        if (!game.sandbox) return false; // weather fronts are sandbox-only
        if (ep.kind === "weather") {
          return storyFrontWeather() === ep.weather && storyInWindow(ep.ax, ep.ay);
        }
        return false;
      }
      /** Live subject ids for the motivation context (bounded: ≤1 front). */
      function storySubjects() {
        const out = [];
        if (!game.sandbox) return out;
        const fw = storyFrontWeather();
        // The front's anchor window check happens at grant time (the anchor
        // rides the queued entry); front activity is the liveness signal here.
        if (fw) out.push(`story:weather:${fw}`);
        return out;
      }
      /** Planner candidate for a live story episode (frozen value copy). */
      function storyCandidate(ep) {
        if (ep.kind === "weather" && Number.isFinite(ep.ax) && Number.isFinite(ep.ay)) {
          return Object.freeze({ id: ep.subjectId, x: ep.ax - cx, y: 0.4, z: ep.ay - cz });
        }
        return null;
      }

      // Observe candidates (worm#122): the worm head plus one LOCAL wide
      let sigGeneration = 0;
      let lastSigCandidates = Object.freeze([]);
      // worm#192 (H7): the last published loaded-site candidate (full frozen
      // record, for the debug probe + framed-once feedback).
      let lastSiteCandidate = null;
      function signatureCandidates() {
        // Read-only value copies, collected each frame the Observe session
        // consumes them — bounded pool scans (≤128 records per pool), never a
        // scene traversal.
        const theme = game.env.theme;
        const sandbox = game.sandbox === true;
        const obs = game.env.obstacles;
        const head = segPos[0];
        // The volcano anchor API attaches its pools by name; the collector
        // frames from the two it reads — caldera vents + harbor pier paths.
        const vulc = sandbox ? volcanoAnchors : arenaVolcanoAnchors;
        // issue #252: the christmas reveal reads the live streamed pools.
        const xmas = sandbox ? christmasAnchors : arenaChristmasAnchors;
        const input = {
          theme,
          sandbox,
          now: performance.now() / 1000,
          generation: sigGeneration,
          subject: head ? { x: head.x, y: head.y, z: head.z } : null,
          focus: { x: cam.target.x, z: cam.target.z },
          cx,
          cz,
          window: sandbox ? { ox: sandOX, oy: sandOY, half: SAND_HALF } : null,
          // CYBER sandbox trains stream exactly under these gates (the same
          // conditions updateSandTrains() enforces per frame); arena trains are
          // the citylife rig, on exactly when the arena theme is CYBER.
          cyber: sandbox
            ? { live: hasCyberCityLife() && avenueStep(obs) > 0 && districtActive(obs), avenueStep: avenueStep(obs) }
            : { live: theme === "CYBER", avenueStep: 0 },
          garden: sandbox ? gardenAnchors : arenaGardenAnchors,
          volcano: { vents: vulc.vents, paths: vulc.paths },
          // issue #252: station + great-fir pools; the collector suppresses
          // anything outside the loaded stream window.
          christmas: { station: xmas.station, firs: xmas.firs },
          // issue #256: live streamed polar outpost anchors for the ascent shot.
          arctic: sandbox ? { station: arcticAnchors.cableLower, dome: arcticAnchors.cableUpper } : null,
        };
        lastSigCandidates = collectSignatureCandidates(input);
        return lastSigCandidates;
      }
      // worm#192 (H7): the loaded site center for the active flagship, or
      // null. Arena centers derive from the frozen art (site-watch.js);
      // sandbox centers come from the cached, window-gated site anchors
      // (siteFrameState / gardenSiteFrameState already enforce theme + arch +
      // streamed window). VOLCANO has no landmark site in sandbox — the
      // harbor is arena-only geography, so it simply publishes nothing there.
      function siteWatchSite() {
        const theme = game.env.theme;
        if (theme === "CYBER") {
          if (!game.sandbox) return SITE_ARENA_CENTER.CYBER;
          const st = siteFrameState();
          if (!st.anchor) return null;
          return { x: st.anchor.x - cx, y: st.anchor.gy + SITE_SANDBOX_Y_LIFT.CYBER, z: st.anchor.y - cz };
        }
        if (theme === "GARDEN") {
          if (!game.sandbox) return SITE_ARENA_CENTER.GARDEN;
          const st = gardenSiteFrameState();
          if (!st.anchor) return null;
          return { x: st.anchor.x - cx, y: st.anchor.gy + SITE_SANDBOX_Y_LIFT.GARDEN, z: st.anchor.y - cz };
        }
        if (theme === "VOLCANO" && !game.sandbox) return SITE_ARENA_CENTER.VOLCANO;
        return null;
      }
      function observeCandidates() {
        const out = [];
        const head = segPos[0];
        if (head) out.push({ id: "worm", x: head.x, y: 0.4, z: head.z });
        if (game.sandbox) {
          // worm#122: head-relative offset anchor — an offset follow, not a
          // true wide (the arena "center" is the genuinely wide anchor).
          if (head) out.push({ id: "wide", x: head.x + 10, y: 0.4, z: head.z - 10 });
        } else {
          out.push({ id: "center", x: 0, y: 0.4, z: 0 });
        }
        // worm#124: the authored-world signature candidate (at most one,
        // frozen, bounded). Missing/evicted anchors yield [] — the planner
        // keeps its generic worm/wide fallback. Never fabricates a target.
        for (const c of signatureCandidates()) {
          out.push({ id: c.id, x: c.x, y: c.y, z: c.z, frame: c.frame });
        }
        // worm#192 (H7): the loaded-site candidate (at most one, frozen,
        // bounded). Published only on a live confirmed change while the site
        // is loaded; missing/evicted/stale/unframed states simply yield
        // nothing — the planner keeps its generic schedule.
        const siteCand = siteWatch.candidates({
          theme: game.env.theme,
          sandbox: game.sandbox === true,
          nowMs: performance.now(),
          site: siteWatchSite(),
        });
        lastSiteCandidate = siteCand;
        if (siteCand) {
          out.push({ id: siteCand.id, x: siteCand.x, y: siteCand.y, z: siteCand.z, frame: siteCand.frame });
        }
        return out;
      }

      // Pointer state: one pointer orbits (right-button or shift-drag pans),
      // two pointers pinch-zoom. Pan deltas queue up and are applied in the
      // render loop, where the camera basis is known.
      const pointers = new Map();
      let panMode = false, pinchDist = 0, pinchCamDist = 0;
      let panDX = 0, panDY = 0;
      const panRight = new THREE.Vector3(), panUp = new THREE.Vector3();
      const clampTarget = () => {
        if (focusActive()) {
          // Feed-focus tether: clamp around the focused cell so a distant
          // event stays reachable instead of being yanked back to the head.
          const ff = camOwner.focus;
          cam.target.x = Math.max(ff.x - 40, Math.min(ff.x + 40, cam.target.x));
          cam.target.z = Math.max(ff.z - 40, Math.min(ff.z + 40, cam.target.z));
        } else if (game.sandbox && segPos[0]) {
          // Infinite world: free-pan stays tethered near the roaming head.
          const lx = 40;
          cam.target.x = Math.max(segPos[0].x - lx, Math.min(segPos[0].x + lx, cam.target.x));
          cam.target.z = Math.max(segPos[0].z - lx, Math.min(segPos[0].z + lx, cam.target.z));
        } else {
          const lx = COLS / 2 + 14, lz = ROWS / 2 + 14;
          cam.target.x = Math.max(-lx, Math.min(lx, cam.target.x));
          cam.target.z = Math.max(-lz, Math.min(lz, cam.target.z));
        }
        cam.target.y = Math.max(0.4, Math.min(10, cam.target.y));
      };
      canvas.addEventListener("contextmenu", (e) => e.preventDefault());
      canvas.addEventListener("pointerdown", (e) => {
        camOwner.userInput(CAMERA_REASON.USER_POINTER, performance.now()); // user grabbed the camera — feed focus yields (worm#109/#120)
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        canvas.style.cursor = "grabbing";
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
          pinchCamDist = cam.dist;
        } else {
          panMode = e.button === 2 || e.shiftKey;
        }
        try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
      });
      canvas.addEventListener("pointermove", (e) => {
        const p = pointers.get(e.pointerId);
        if (!p) return;
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        p.x = e.clientX; p.y = e.clientY;
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d > 10 && pinchDist > 10) {
            cam.dist = Math.max(9, Math.min(60, pinchCamDist * pinchDist / d));
          }
          return;
        }
        if (panMode) { panDX += dx; panDY += dy; }
        else {
          cam.az -= dx * 0.006;
          cam.el = Math.max(CAM_EL_MIN, Math.min(CAM_EL_MAX, cam.el + dy * 0.004));
        }
      });
      const endPointer = (e) => {
        pointers.delete(e.pointerId);
        if (pointers.size < 2) pinchDist = 0;
        if (pointers.size === 0) { panMode = false; canvas.style.cursor = "grab"; }
      };
      canvas.addEventListener("pointerup", endPointer);
      canvas.addEventListener("pointercancel", endPointer);
      canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        camOwner.userInput(CAMERA_REASON.USER_ZOOM, performance.now()); // zoom is user input — end any feed focus (worm#109/#120)
        cam.dist = Math.max(9, Math.min(60, cam.dist * Math.exp(e.deltaY * 0.0012)));
      }, { passive: false });
      canvas.addEventListener("dblclick", () => {
        camOwner.userInput(CAMERA_REASON.RESET, performance.now()); // reset is user input — end any feed focus (worm#120)
        cam.az = DEFAULT_AZ; cam.el = DEFAULT_EL; cam.dist = DEFAULT_DIST;
      });

      // Single final pose application (worm#120): follow/focus lerps, the pan
      function applyCameraPose(dt, widen = true, shakeScale = 1) {
        // worm#199: subtle damped recoil instead of per-frame white noise.
        camShake.setReducedMotion(!!(reducedMql && reducedMql.matches));
        const sh = camShake.update(dt, shakeScale);
        // worm#122: the Observe shot planner already widens distance for narrow
        const dist = cam.dist * (widen ? Math.max(1, 1.45 / Math.max(0.4, camera.aspect)) : 1);
        camera.position.set(
          cam.target.x + Math.sin(cam.az) * Math.cos(cam.el) * dist + sh.x,
          cam.target.y + Math.sin(cam.el) * dist + sh.y,
          cam.target.z + Math.cos(cam.az) * Math.cos(cam.el) * dist + sh.z);
        camera.lookAt(cam.target.x + sh.x * 0.5, cam.target.y + sh.y * 0.5, cam.target.z + sh.z * 0.5);
      }

      const segPos = [];   // render-smoothed segment positions (Vector3 per index)
      const occ = new Uint8Array(GROUND_N);
      const trailEnergy = new Float32Array(GROUND_N); // CYBER reactive-floor decay field
      const ripples = [];  // expanding square shockwaves (eat / death)
      const cyberTrail = new THREE.Color("#22d3ee");
      const cyberTrace = new THREE.Color("#155e75");
      let appliedTheme = "", appliedWalls = "";
      const gridA = new THREE.Color(), gridB = new THREE.Color();
      // Mood morph state: severity palettes (MOODS) blend over the active
      // theme while reactive events hold. moodK animates toward moodTargetK
      // every frame; k=0 is pure theme, k=1 is pure mood.
      let moodId = null, moodK = 0, moodTargetK = 0;
      const palScratch = { bg: "", grid: "", head: "", body: "", food: "", rock: "", border: "" };
      const atmScratch = { fog: 0, sun: "", sunI: 0, amb: "", ambI: 0, fill: "", fillI: 0 };
      const blendA = new THREE.Color(), blendB = new THREE.Color();
      // Per-channel blend: hex strings lerp in RGB, numbers lerp linearly,
      // anything else (motes mode, glow flags) passes through from the theme.
      function blendInto(out, base, mood, k) {
        for (const key of Object.keys(base)) {
          const b = base[key], m = mood ? mood[key] : undefined;
          if (typeof b === "number") out[key] = typeof m === "number" ? b + (m - b) * k : b;
          else if (typeof m === "string" && m.charAt(0) === "#") {
            blendA.set(b);
            if (k > 0) blendA.lerp(blendB.set(m), k);
            out[key] = "#" + blendA.getHexString();
          } else out[key] = b;
        }
        return out;
      }
      // Weather tint blending on top of the theme's base scene colors: the
      const tintCache = new Map();
      const wTint = new THREE.Color(), wFillTint = new THREE.Color();
      function tintOf(hex) {
        let t = tintCache.get(hex);
        if (!t) { t = new THREE.Color(hex); tintCache.set(hex, t); }
        return t;
      }
      function applySceneColors(pal, atm) {
        const w = effectiveWeather(game.env.theme, game.env.weather);
        const kb = w.colorBlend || 0;
        clearColor.set(pal.bg);
        scene.fog.color.set(pal.bg);
        if (kb > 0 && w.fogColor) {
          wTint.copy(tintOf(w.fogColor));
          clearColor.lerp(wTint, kb);
          scene.fog.color.lerp(wTint, kb);
        }
        renderer.setClearColor(clearColor, 1);
        ambient.color.set(atm.amb);
        sun.color.set(atm.sun);
        fillLight.color.set(atm.fill);
        const kl = w.lightBlend || 0;
        if (kl > 0 && w.lightTint) {
          wTint.copy(tintOf(w.lightTint));
          ambient.color.lerp(wTint, kl);
          sun.color.lerp(wTint, kl);
        }
        const kf = w.fillBlend != null ? w.fillBlend : kl;
        if (kf > 0 && (w.fillTint || w.lightTint)) {
          wFillTint.copy(tintOf(w.fillTint || w.lightTint));
          fillLight.color.lerp(wFillTint, kf);
        }
        // Tuner overrides (worm#60) ride on top of the derived baseline —
        // re-applied here so theme/weather/mood changes never drop them.
        if (tune.fogColor) scene.fog.color.set(tune.fogColor);
        if (tune.ambColor) ambient.color.set(tune.ambColor);
        if (tune.sunColor) sun.color.set(tune.sunColor);
        if (tune.fillColor) fillLight.color.set(tune.fillColor);
      }
      // Re-apply the one-shot look targets from a (possibly blended) pair.
      function applyMoodColors(pal, atm) {
        applySceneColors(pal, atm);
        fillLight.intensity = tune.fillI != null ? tune.fillI : atm.fillI;
        gridA.set(pal.grid);
        gridB.set(pal.grid).multiplyScalar(0.78);
        matHorizon.color.set(pal.grid).multiplyScalar(0.5);
        matWall.color.set(pal.border);
        matHead.color.set(pal.head);
        matApple.color.set(pal.food);
        matApple.emissive.set(pal.food);
        matAppleLite.color.set(pal.food).lerp(WHITE, 0.45);
        matAppleLite.emissive.set(pal.food);
        glowMat.color.set(pal.food);
      }
      let fps = 60;

      // ---- Themed voxel background decor ------------------------------------
      const decorGroup = new THREE.Group();
      scene.add(decorGroup);
      const decorMats = [];
      const decorMatCache = new Map();
      let builtDecor = "";

      function dmat(color, emissive, ei) {
        const k = color + "|" + (emissive || "") + "|" + (ei || 0);
        let m = decorMatCache.get(k);
        if (!m) {
          m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.02, emissive: emissive || "#000000", emissiveIntensity: ei || 0, fog: false });
          decorMatCache.set(k, m);
          decorMats.push(m);
        }
        return m;
      }

      // Registry-driven distance fog on decor materials (decorFog flag):
      let decorFogOn = false;
      function applyDecorFog(on) {
        decorFogOn = on;
        for (const m of decorMats) {
          if (m.fog !== on) { m.fog = on; m.needsUpdate = true; }
        }
        // Sandbox glow layers (windows, neon strips, steam) follow the same
        // weather flag so fog leaves only the glowing worm readable.
        for (const m of [matSandGlow, matWindow, matPlume]) {
          if (m.fog !== on) { m.fog = on; m.needsUpdate = true; }
        }
      }

      // db(x, baseY, z, sx, sy, sz, color, emissive?, emissiveIntensity?)
      function db(x, baseY, z, sx, sy, sz, color, emissive, ei) {
        const m = new THREE.Mesh(box, dmat(color, emissive, ei));
        m.position.set(x, baseY + sy / 2, z);
        m.scale.set(sx, sy, sz);
        decorGroup.add(m);
        return m;
      }

      // ---- Live tuner surface (worm#60: ?tune=1 / Shift+G) ------------------
      const tune = {
        fogColor: null, fogDensity: null, decorFog: null,
        ambColor: null, ambI: null, sunColor: null, sunI: null,
        fillColor: null, fillI: null,
        particleMul: 1, windSpeed: null, snowCover: null,
        // Reactive floor (issue #62): trail/residue tint strength, mood-wash
        // strength on the streamed floor, and the ambient-cue master toggle.
        trailGain: 0.55, resGain: 1, moodFloor: 1, cues: false,
      };
      function applyFogTune() {
        if (tune.fogColor) scene.fog.color.set(tune.fogColor);
        if (tune.fogDensity != null) scene.fog.density = tune.fogDensity;
      }
      function applyLightTune() {
        if (tune.ambColor) ambient.color.set(tune.ambColor);
        if (tune.sunColor) sun.color.set(tune.sunColor);
        if (tune.fillColor) fillLight.color.set(tune.fillColor);
      }
      function applyTune(patch) {
        if (!patch) return getTune();
        if (patch.fogColor !== undefined) tune.fogColor = patch.fogColor;
        if (patch.fogDensity !== undefined) tune.fogDensity = patch.fogDensity;
        if (patch.decorFog !== undefined) tune.decorFog = patch.decorFog;
        if (patch.ambColor !== undefined) tune.ambColor = patch.ambColor;
        if (patch.ambI !== undefined) tune.ambI = patch.ambI;
        if (patch.sunColor !== undefined) tune.sunColor = patch.sunColor;
        if (patch.sunI !== undefined) tune.sunI = patch.sunI;
        if (patch.fillColor !== undefined) tune.fillColor = patch.fillColor;
        if (patch.fillI !== undefined) tune.fillI = patch.fillI;
        if (patch.particleMul !== undefined) tune.particleMul = patch.particleMul;
        if (patch.windSpeed !== undefined) tune.windSpeed = patch.windSpeed;
        if (patch.snowCover !== undefined) tune.snowCover = patch.snowCover;
        if (patch.trailGain !== undefined) tune.trailGain = patch.trailGain;
        if (patch.resGain !== undefined) tune.resGain = patch.resGain;
        if (patch.moodFloor !== undefined) tune.moodFloor = patch.moodFloor;
        if (patch.cues !== undefined) tune.cues = patch.cues;
        applyFogTune();
        applyLightTune();
        if (patch.decorFog !== undefined) {
          const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
          applyDecorFog(tune.decorFog != null ? tune.decorFog : !!w.decorFog);
        }
        if (patch.fx) for (const k of Object.keys(patch.fx)) postfx.setParam(k, patch.fx[k]);
        if (patch.fxReset) postfx.resetParams();
        return getTune();
      }
      // Live snapshot for the tuner GUI + "Copy Preset JSON" (data.js feed).
      function getTune() {
        const w = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
        return {
          fogColor: "#" + scene.fog.color.getHexString(),
          fogDensity: +scene.fog.density.toFixed(4),
          decorFog: decorFogOn,
          ambColor: "#" + ambient.color.getHexString(),
          ambI: +ambient.intensity.toFixed(3),
          sunColor: "#" + sun.color.getHexString(),
          sunI: +sun.intensity.toFixed(3),
          fillColor: "#" + fillLight.color.getHexString(),
          fillI: +fillLight.intensity.toFixed(3),
          particleMul: tune.particleMul,
          windSpeed: tune.windSpeed != null ? tune.windSpeed : (w.wind || 0),
          snowCover: tune.snowCover != null ? tune.snowCover : (w.snowCover || 0),
          trailGain: tune.trailGain,
          resGain: tune.resGain,
          moodFloor: tune.moodFloor,
          cues: tune.cues,
          weather: game.env.weather,
          theme: game.env.theme,
          fx: postfx.params(),
        };
      }

      // ---- Theme rigs (src/rigs/*) ----------------------------------------
      // Meshes and per-frame animation for CYBER live in modules; the renderer
      // owns the shared box/dummy/tmpColor and passes them in as ctx.
      const cyberRig = createCyberRig(THREE, { box, dummy, scene, game, cx, cz, head, BODY_MAX });
      // worm#179 (I3): CYBER east worksite sequence — the night crew's
      // skybridge hoist, driven only by the confirmed landmark pose through
      // the read-only lane. Self-gating (theme + arena + pose); thin binding.
      const cyberWorksRig = createCyberWorksRig(THREE, { box, dummy, scene, game, tmpColor,
        reducedMotion: () => !!(reducedMql && reducedMql.matches) });
      // worm#182 (I5): CYBER landmark SITE in Sandbox — the same worksite
      const cyberSiteRig = createCyberSiteRig(THREE, { box, dummy, scene, game, tmpColor,
        reducedMotion: () => !!(reducedMql && reducedMql.matches), cx, cz });
      // worm#193 (J6): the GARDEN cedar site — the SANDBOX sibling of the Arena
      const gardenSiteRig = createGardenSiteRig(THREE, { box, dummy, scene, game, tmpColor,
        reducedMotion: () => !!(reducedMql && reducedMql.matches), cx, cz });
      // worm#264 (P1 massing study): the CYBER arcology massing landmark — a
      const arcologyRig = createArcologyRig(THREE, { box, dummy, scene, game, tmpColor,
        reducedMotion: () => !!(reducedMql && reducedMql.matches), cx, cz });
      // worm#194 (K5): the VOLCANO headland — the SANDBOX sibling of the Arena's
      // curved shore; the one seasonal coast landmark a streamed island revisit
      // preserves (window-gated, frozen art, permanent lamp line).
      const headlandRig = createVolcanoHeadlandRig(THREE, { box, dummy, scene, game, tmpColor,
        reducedMotion: () => !!(reducedMql && reducedMql.matches), cx, cz });
      const cityLife = createCityLife(THREE, { box, dummy, scene, game, tmpColor, cx, cz, tune });
      const fireworks = createFireworks(THREE, { box, dummy, scene, game, tmpColor });
      // issue #251: gingerbread residents walk the Christmas village.
      // Constructed once; self-gates to CHRISTMAS the same way fireworks
      // gate to JULY4/NEWYEAR, so leaving the theme drops the count to zero.
      // issue #289 adds the snack lane: cx/cz put the worm's head in the
      // village's own space, and chew() gives the bite its face.
      // issue #252 item 2: in Sandbox the folk bind to live anchors;
      // the arena path keeps using the authored graph/roster.
      const xmasFolk = createChristmasFolk(THREE, {
        box, scene, game, tmpColor, cx, cz,
        anchors: christmasAnchors,
        reducedMotion: () => !!(reducedMql && reducedMql.matches),
        onSnack: () => chew(),
      });
      // issue #250: the through train runs instead of standing parked. The
      // consist is no longer emitted by the placement tables — this rig owns
      // it, so there is no static copy left ghosting the track behind it.
      // issue #252 item 2: in Sandbox the run axis comes from the live
      // station pool; the arena path keeps using TRACK_X/RUN_FROM.
      const xmasTrain = createChristmasTrain(THREE, {
        box, scene, game,
        anchors: christmasAnchors,
        reducedMotion: () => !!(reducedMql && reducedMql.matches),
      });
      // issue #254 follow-up: living arctic outpost — wildlife, residents,
      // ice fishers, sled team, lift cabins, balloon, growing tower, sun/moon.
      const arcticRig = createArcticRig(THREE, { box, scene, game,
        anchors: arenaArcticAnchors, sandboxAnchors: arcticAnchors });
      let arcticCycleWasOn = false;
      const skyClouds = createSkyClouds(THREE, { box, dummy, scene, game, camera });
      const hurricane = createHurricaneStorm(THREE, { box, dummy, scene, game, tmpColor, camera });
      // Weather particle physics: landing splashes + ground residue decals
      let debrisRig = null;
      const weatherFx = createWeatherFx(THREE, { box, dummy, scene, game, tmpColor, cx, cz, cam, tune, trail: sandTrail,
        onMeteorImpact: (wx, wz) => { if (debrisRig) debrisRig.meteorImpact(wx, wz); },
        // worm#221: strike-class weather (VOLCANO LAVARAIN/EMBERFALL) lands
        // physical damage through the debris lane (rig validates + rate-limits).
        onWeatherStrike: (wx, wz) => { if (debrisRig) debrisRig.weatherStrike(wx, wz); },
        // worm#221: ocean meteor impacts trigger coastal surge/flooding +
        // subtle damped island tremor.
        onOceanImpact: (wx, wz) => {
          if (debrisRig) debrisRig.oceanImpact(wx, wz);
          if (game.env.theme === "VOLCANO" && camShake) camShake.trigger(0.05);
        } });
      // worm#218: real-time voxel debris & impact physics (src/rigs/
      debrisRig = createVoxelDebrisRig(THREE, { box, dummy, scene, game, tmpColor, cx, cz, cam, tune,
        reducedMotion: () => !!(reducedMql && reducedMql.matches),
        spark: (x, y, z, hex, n, power) => weatherFx.sparkBurst(x, y, z, hex, n, power) });
      // worm#219: couple the visible CYBER tornado funnels (incl. the baby
      debrisRig.attachTornadoField(() => (hurricane.active ? hurricane.twisters : null));
      // Zen-garden living layer (worm#55): koi, rain ripples, bamboo sway,
      const volcanoRig = createVolcanoRig(THREE, {
        box, dummy: new THREE.Object3D(), scene, game, tmpColor, cam,
        anchors: volcanoAnchors, arenaAnchors: arenaVolcanoAnchors,
        reducedMotion: () => !!(reducedMql && reducedMql.matches),
      });
      const gardenRig = createGardenRig(THREE, { box, dummy, scene, game, tmpColor, cam, tune, anchors: gardenAnchors, arenaAnchors: arenaGardenAnchors, matWater });
      // worm#188 (J4): GARDEN lantern-walk sequence — a bough grows in tapered
      const gardenWorksRig = createGardenWorksRig(THREE, { box, dummy, scene, game, tmpColor,
        reducedMotion: () => !!(reducedMql && reducedMql.matches) });
      // Voxel-faithful post-processing (worm#60): thresholded bloom + weather/
      const postfx = createPostFx(THREE, renderer, {});
      const dbsVec = new THREE.Vector2();   // drawing-buffer size for RT resize
      window.__cloudDebug = () => skyClouds.debug();
      window.__forceBolt = () => skyClouds.forceBolt();
      window.__hurricaneDebug = () => hurricane.debug();
      window.__hurricanePlace = (i, x, z) => hurricane.placeTwister(i, x, z);
      window.__xmasFolkDebug = () => xmasFolk.debug();
      window.__xmasTrainDebug = () => xmasTrain.debug();
      window.__arcticDebug = () => arcticRig.debug();
      window.__arcticDay = (phase) => setArcticDayPhase(phase);
      // Cloud-bank preference (HUD toggle, persisted by main.js). The rig is
      // CYBER-gated regardless of this switch.
      try { skyClouds.setCloudsEnabled(localStorage.getItem(storageKey("worm-clouds")) !== "0"); } catch (e) { /* private mode */ }

      function releaseIslandBatches() {
        if (!String(builtDecor).startsWith("VOLCANO")) return;
        for (const mesh of decorGroup.children) if (mesh.isInstancedMesh) mesh.dispose();
      }

      // K3 (worm#189): the VOLCANO arena bake key carries the confirmed
      // season so the shelf re-bakes on confirmed-season change and
      // reconstructs immediately after reload. The URL review seam still
      // wins for staged evidence; sandbox keeps the plain theme key.
      function volcanoSeasonConfirmed() {
        const seam = volcanoSeasonFromSearch(globalThis.location?.search ?? "");
        if (seam) return seam;
        const p = game.landmarkView && typeof game.landmarkView.pose === "function" ? game.landmarkView.pose() : null;
        const name = p && p.stage ? p.stage.name : null;
        return VOLCANO_SEASONS.includes(name) ? name : DEFAULT_VOLCANO_SEASON;
      }
      function decorKeyFor(themeId) {
        return themeId === "VOLCANO" && !game.sandbox ? "VOLCANO:" + volcanoSeasonConfirmed() : themeId;
      }

      function buildDecor(themeId) {
        const key = decorKeyFor(themeId);
        if (key === builtDecor) return;
        releaseIslandBatches();
        builtDecor = key;
        for (const m of decorMats) m.dispose();
        decorMats.length = 0;
        decorMatCache.clear();
        decorGroup.clear();
        arenaVolcanoAnchors.reset();
        arenaGardenAnchors.waters.n = 0; arenaGardenAnchors.bridges.n = 0;
        arenaGardenAnchors.lanterns.n = 0; arenaGardenAnchors.torii.n = 0;
        arenaGardenAnchors.bamboos.n = 0; arenaGardenAnchors.trees.n = 0; arenaGardenAnchors.pagodas.n = 0;
        for (const list of Object.values(arenaChristmasAnchors)) list.n = 0;
        resetArcticAnchors(arenaArcticAnchors);
        // worm#124: the arena anchor pools were just reset — stamp the new
        // identity so signature candidates collected before this rebuild are
        // provably stale (generation mismatch suppresses them).
        sigGeneration += 1;
        buildThemeDecor(themeId, { db, THREE, box, dummy, decorGroup, decorMats, tmpColor, gardenAnchors: arenaGardenAnchors, volcanoAnchors: arenaVolcanoAnchors, christmasAnchors: arenaChristmasAnchors, arcticAnchors: arenaArcticAnchors, volcanoSeason: themeId === "VOLCANO" ? volcanoSeasonConfirmed() : null });
      }

      function applyWorldLook() {
        if (game.env.theme === "ARCTIC" && appliedTheme !== "ARCTIC") resetArcticDay(performance.now());
        const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
        const atm = THEME_ATMOSPHERE[game.env.theme] || THEME_ATMOSPHERE.CYBER;
        appliedTheme = game.env.theme;
        appliedWalls = game.env.walls;
        curAtm = atm;
        livePal = pal;
        baseFog = atm.fog;

        applySceneColors(pal, atm);
        ambient.intensity = tune.ambI != null ? tune.ambI : atm.ambI;
        sun.intensity = tune.sunI != null ? tune.sunI : atm.sunI;
        fillLight.intensity = tune.fillI != null ? tune.fillI : atm.fillI;

        gridA.set(pal.grid);
        gridB.set(pal.grid).multiplyScalar(0.78);
        matHorizon.color.set(pal.grid).multiplyScalar(0.5);
        matWall.color.set(pal.border);
        const pumpkin = (THEME_REGISTRY[game.env.theme] || {}).headStyle === "pumpkin";
        const smoothWorm = wormStyleOf(game.env.theme) === "smooth";
        head.geometry = smoothWorm ? smoothHeadGeo : box;
        body.geometry = smoothWorm ? smoothBodyGeo : box;
        matHead.color.set(pumpkin ? "#f97316" : pal.head);
        head.scale.set(
          pumpkin ? 1.05 : (smoothWorm ? 0.98 : 0.95),
          pumpkin ? 0.88 : (smoothWorm ? 0.86 : 0.95),
          pumpkin ? 1.05 : (smoothWorm ? 1.14 : 0.95)
        );
        face.position.set(0, smoothWorm ? 0.08 : 0.1, smoothWorm ? 0.47 : 0.46);
        pumpkinStem.visible = pumpkin;
        koiCrest.visible = smoothWorm && !pumpkin;
        matSclera.color.set(pumpkin ? "#fde047" : "#f8fafc");
        matPupil.color.set(pumpkin ? "#431407" : "#0f172a");
        matMouth.color.set(pumpkin ? "#fde047" : "#0f172a");
        matApple.color.set(pal.food);
        matApple.emissive.set(pal.food);
        matAppleLite.color.set(pal.food).lerp(WHITE, 0.45);
        matAppleLite.emissive.set(pal.food);
        glowMat.color.set(pal.food);
        walls.visible = !game.sandbox && game.env.walls === "SOLID";
        const isCyber = game.env.theme === "CYBER";
        cyberRig.group.visible = isCyber;
        cyberRig.headRig.visible = isCyber;

        moteMode = atm.motes;
        for (let i = 0; i < MOTE_MAX; i++) {
          if (moteMode === "rain") tmpColor.set("#4ade80");
          else if (moteMode === "pollen") tmpColor.set(i % 3 ? "#fef3c7" : "#ffffff");
          else if (moteMode === "embers") tmpColor.set(i % 2 ? "#fb923c" : "#ef4444");
          else if (moteMode === "snow") tmpColor.set(i % 2 ? "#ffffff" : "#dbeafe");
          else if (moteMode === "petals") tmpColor.set(i % 3 === 2 ? "#fbcfe8" : "#f9a8d4");
          else tmpColor.set(i % 2 ? "#22d3ee" : "#ec4899");
          motes.setColorAt(i, tmpColor);
        }
        if (motes.instanceColor) motes.instanceColor.needsUpdate = true;

        if (moodK === 0 && sandTintOn) updateSandMoodTint(0, null, null);
        buildDecor(game.env.theme);
        applyWeatherLook();
      }

      function burst(gx, gy, colorHex, n, power) {
        const wx = gx - cx, wz = gy - cz;
        for (let k = 0; k < n; k++) {
          const idx = dustCursor;
          dustCursor = (dustCursor + 1) % DUST_MAX;
          const p = dustState[idx];
          const ang = Math.random() * Math.PI * 2;
          const sp = (1.2 + Math.random() * 2.4) * power;
          p.alive = true;
          p.x = wx + (Math.random() - 0.5) * 0.4;
          p.y = 0.35 + Math.random() * 0.3;
          p.z = wz + (Math.random() - 0.5) * 0.4;
          p.vx = Math.cos(ang) * sp;
          p.vz = Math.sin(ang) * sp;
          p.vy = (1.8 + Math.random() * 2.6) * power;
          p.maxLife = p.life = 0.55 + Math.random() * 0.5;
          p.size = 0.09 + Math.random() * 0.1;
          const roll = Math.random();
          if (roll < 0.55) tmpColor.set(colorHex);
          else if (roll < 0.8) tmpColor.set(colorHex).lerp(WHITE, 0.55);
          else tmpColor.set("#ffffff");
          dust.setColorAt(idx, tmpColor);
        }
        dustDirty = true;
        // Layer C (worm#60): crisp additive spark cubes ride the dust burst —
        // the bloom threshold picks them up as emissive voxels.
        weatherFx.sparkBurst(wx, 0.4, wz, colorHex, Math.max(3, n >> 1), power);
        // Big bursts (eat / death) kick off a floor ripple; sparks don't.
        if (power >= 0.9) {
          if (game.sandbox) {
            if (game.env.theme === "CYBER") sandTrail.ripple(gx, gy, performance.now());
          } else {
            ripples.push({ x: gx, y: gy, t: performance.now() });
          }
        }
      }

      function death(seg) {
        const pal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
        burst(seg.x, seg.y, pal.head, 16, 1.5);
        burst(seg.x, seg.y, pal.body, 12, 1.2);
        // Layer C (worm#60): chunky tumbling debris voxels at the death site.
        weatherFx.debrisBurst(seg.x - cx, seg.y - cz, pal.body, 8);
        // worm#199: capped damped recoil (was cam.shake = 0.9 white noise).
        camShake.trigger(SHAKE.DEATH);
        deadUntil = performance.now() + 1100;
        // worm#122: trace the death for the observe probe; reacquisition is
        // the shot planner's bounded-reframe contract (the respawned head is
        // a teleport away, so the next plan reframes to it without a cut).
        observeSession.onWorldEvent(OBSERVE_EVENT.DEATH, performance.now());
      }

      function chew() {
        chewUntil = performance.now() + 380;
        cyberRig.state.surgeUntil = performance.now() + 520;
      }

      // Face animation: blink timer, pupil tracking toward the nearest fruit
      // (converted into head-local space), chew cycle, and a dizzy dead face.
      function updateFace(ts, dt) {
        // EERIE: unnervingly long unblinking stares with rare sharp blinks,
        // plus asymmetric eye twitches (one socket jerks off-beat).
        if (ts > blinkAt) {
          blinkUntil = ts + (wormEerie ? 70 : 130);
          blinkAt = ts + (wormEerie ? 9000 + Math.random() * 12000 : 1800 + Math.random() * 3800);
        }
        if (wormEerie && ts > twitchAt) {
          twitchUntil = ts + 110;
          twitchSide = Math.random() < 0.5 ? -1 : 1;
          twitchAt = ts + 1800 + Math.random() * 5200;
        }
        const dead = ts < deadUntil;
        const ease = Math.min(1, dt * 14);
        const eyeY = dead ? 0.08 : (ts < blinkUntil ? 0.12 : 1);
        let lookX = Math.sin(ts * 0.0007) * 0.02, lookY = Math.cos(ts * 0.0005) * 0.012;
        if (game.foods.length && game.worm.length) {
          let best = null, bestD = 1e9;
          const hd = game.worm[0];
          for (const f of game.foods) {
            const ddx = f.x - hd.x, ddy = f.y - hd.y;
            const dd = ddx * ddx + ddy * ddy;
            if (dd < bestD) { bestD = dd; best = f; }
          }
          if (best) {
            const dx = (best.x - cx) - head.position.x, dz = (best.y - cz) - head.position.z;
            const len = Math.hypot(dx, dz) || 1;
            const fx = dx / len, fz = dz / len;
            const fwdX = Math.sin(cam.headYaw), fwdZ = Math.cos(cam.headYaw);
            const rgtX = Math.cos(cam.headYaw), rgtZ = -Math.sin(cam.headYaw);
            lookX = Math.max(-1, Math.min(1, fx * rgtX + fz * rgtZ)) * 0.045;
            lookY = Math.max(-1, Math.min(1, fx * fwdX + fz * fwdZ)) * 0.022;
          }
        }
        for (let ei = 0; ei < eyes.length; ei++) {
          const e = eyes[ei];
          const side = ei === 0 ? -1 : 1;
          const tw = wormEerie && !dead && ts < twitchUntil && side === twitchSide;
          e.g.scale.y += (eyeY - e.g.scale.y) * Math.min(1, dt * 24);
          // Pinpoint pupils snap (not glide) under the animatronic pass;
          // tracking stays irregular via the twitch offsets.
          const k = wormEerie ? Math.min(1, dt * 40) : ease;
          e.pupil.position.x += ((dead ? 0 : lookX) + (tw ? side * 0.035 : 0) - e.pupil.position.x) * k;
          e.pupil.position.y += ((dead ? 0 : lookY) + (tw ? 0.02 : 0) - e.pupil.position.y) * k;
          const ps = dead ? 0.01 : (wormEerie ? 0.42 : 1);
          e.pupil.scale.x += (ps - e.pupil.scale.x) * ease;
          e.pupil.scale.y = e.pupil.scale.x;
          e.g.rotation.z = wormEerie ? (tw ? side * 0.14 : 0) : 0;
        }
        // Widened, broken dark mouth under the animatronic pass.
        const chewOpen = ts < chewUntil ? 1 + 2.2 * Math.abs(Math.sin((chewUntil - ts) * 0.05)) : 1;
        const mY = dead ? 2.6 : chewOpen;
        mouth.scale.y += ((wormEerie ? mY * 1.35 : mY) - mouth.scale.y) * Math.min(1, dt * 18);
        mouth.scale.x += ((wormEerie ? 1.55 : 1) - mouth.scale.x) * Math.min(1, dt * 18);
      }

      function updateDust(dt) {
        for (let i = 0; i < DUST_MAX; i++) {
          const p = dustState[i];
          if (!p.alive) continue;
          p.vy -= 7.5 * dt;
          p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
          const floor = p.size * 0.5;
          if (p.y < floor) { p.y = floor; p.vy *= -0.38; p.vx *= 0.82; p.vz *= 0.82; }
          p.life -= dt;
          if (p.life <= 0) { p.alive = false; }
          const s = p.alive ? p.size * Math.min(1, p.life / p.maxLife + 0.25) : 0;
          dummy.position.set(p.x, p.y, p.z);
          dummy.rotation.set(p.life * 5 + i, p.life * 7, 0);
          dummy.scale.set(s, s, s);
          dummy.updateMatrix();
          dust.setMatrixAt(i, dummy.matrix);
        }
        dust.instanceMatrix.needsUpdate = true;
        if (dustDirty) { dust.instanceColor.needsUpdate = true; dustDirty = false; }
      }

      function updateMotes(dt, ts) {
        for (let i = 0; i < MOTE_MAX; i++) {
          const m = moteState[i];
          if (moteMode === "rain") {
            m.y -= (3.2 + m.scale * 12) * dt;
            m.x += Math.sin(ts * 0.001 + m.phase) * 0.15 * dt;
            if (m.y < 0.1) { m.y = 7 + Math.random() * 3; m.x = weatherWX + (Math.random() - 0.5) * COLS; m.z = weatherWZ + (Math.random() - 0.5) * ROWS; }
          } else if (moteMode === "pollen") {
            m.y += m.vy * 0.5 * dt;
            m.x += Math.sin(ts * 0.0008 + m.phase) * 0.4 * dt;
            m.z += Math.cos(ts * 0.0007 + m.phase * 1.3) * 0.4 * dt;
            if (m.y > 5.5) { m.y = 0.2; m.x = weatherWX + (Math.random() - 0.5) * COLS; m.z = weatherWZ + (Math.random() - 0.5) * ROWS; }
          } else if (moteMode === "embers") {
            m.y += (0.7 + m.vy) * dt;
            m.x += Math.sin(ts * 0.002 + m.phase) * 0.6 * dt;
            if (m.y > 4.5) { m.y = 0.15; m.x = weatherWX + (Math.random() - 0.5) * COLS; m.z = weatherWZ + (Math.random() - 0.5) * ROWS; }
          } else if (moteMode === "snow") {
            m.y -= (0.5 + m.scale * 6) * dt;
            m.x += Math.sin(ts * 0.0012 + m.phase) * 0.5 * dt;
            m.z += Math.cos(ts * 0.0009 + m.phase * 1.3) * 0.35 * dt;
            if (m.y < 0.1) { m.y = 6 + Math.random() * 3; m.x = weatherWX + (Math.random() - 0.5) * COLS; m.z = weatherWZ + (Math.random() - 0.5) * ROWS; }
          } else if (moteMode === "petals") {
            // worm#55: sakura drift — slow fluttering fall with a gentle
            // lateral breeze, wrapping at ground level like the snow mode.
            m.y -= (0.35 + m.scale * 3) * dt;
            m.x += Math.sin(ts * 0.0011 + m.phase) * 0.55 * dt + 0.12 * dt;
            m.z += Math.cos(ts * 0.0008 + m.phase * 1.3) * 0.45 * dt;
            if (m.y < 0.1) { m.y = 5.5 + Math.random() * 3; m.x = weatherWX + (Math.random() - 0.5) * COLS; m.z = weatherWZ + (Math.random() - 0.5) * ROWS; }
          } else {
            m.x += m.vx * dt;
            m.y += Math.sin(ts * 0.001 + m.phase) * 0.25 * dt;
            m.z += m.vz * dt;
            if (m.x - weatherWX > COLS / 2) { m.x = weatherWX + COLS / 2; m.vx *= -1; }
            else if (m.x - weatherWX < -COLS / 2) { m.x = weatherWX - COLS / 2; m.vx *= -1; }
            if (m.z - weatherWZ > ROWS / 2) { m.z = weatherWZ + ROWS / 2; m.vz *= -1; }
            else if (m.z - weatherWZ < -ROWS / 2) { m.z = weatherWZ - ROWS / 2; m.vz *= -1; }
            m.y = Math.max(0.25, Math.min(5, m.y));
          }
          const flick = moteMode === "embers" ? 0.7 + 0.3 * Math.sin(ts * 0.02 + m.phase * 7) : 1;
          const sy = moteMode === "rain" ? m.scale * 6 : m.scale;
          dummy.position.set(m.x, m.y, m.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(m.scale * flick, sy * flick, m.scale * flick);
          dummy.updateMatrix();
          motes.setMatrixAt(i, dummy.matrix);
        }
        motes.instanceMatrix.needsUpdate = true;
      }

      function resize() {
        const w = Math.max(280, wrap.clientWidth);
        const h = Math.max(240, wrap.clientHeight || Math.round(w * ROWS / COLS));
        renderer.setSize(w, h, false);
        // Post-processing targets follow the drawing buffer (pixel-ratio scaled).
        renderer.getDrawingBufferSize(dbsVec);
        postfx.setSize(dbsVec.x, dbsVec.y);
        canvas.style.height = h + "px";
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }

      function render(ts, dt) {
        fps += ((dt > 0 ? 1 / dt : 60) - fps) * 0.08;
        if (game.env.theme !== appliedTheme || game.env.walls !== appliedWalls) applyWorldLook();
        // K3: a confirmed-season change re-bakes the VOLCANO shelf in place
        // (thin binding — the season resolution lives with the bake key).
        else if (game.env.theme === "VOLCANO" && !game.sandbox && decorKeyFor("VOLCANO") !== builtDecor) buildDecor("VOLCANO");
        if (game.env.theme !== lastCamTheme) {
          lastCamTheme = game.env.theme;
          // A hop drops any live feed focus — the focused cell belonged to
          // the previous world's framing and is never restored (worm#120).
          camOwner.themeHop(performance.now());
          // worm#122: trace the world change (the cinematic continues — a
          // hop swaps presentation, not the observed subject).
          observeSession.onWorldEvent(OBSERVE_EVENT.HOP, performance.now());
        }
        if (game.env.weather !== appliedWeather) applyWeatherLook();
        // Sandbox mode: flip arena<->sandbox visibility on toggle, stream the
        const sandOn = !!game.sandbox;
        const isCyber = game.env.theme === "CYBER";
        if (sandOn !== appliedSandbox) { appliedSandbox = sandOn; applySandboxMode(sandOn); }
        if (sandOn) {
          updateSandbox();
          weatherWX = cam.target.x; weatherWZ = cam.target.z;
          sun.position.set(cam.target.x + 11, 19, cam.target.z + 8);
          sun.target.position.set(cam.target.x, 0, cam.target.z);
          horizon.position.x = cam.target.x;
          horizon.position.z = cam.target.z;
          skyClouds.group.position.set(cam.target.x, 0, cam.target.z);
          // worm#61: the static arena decorGroup NEVER mounts in Sandbox —
          decorGroup.visible = false;
          updateTowerCutaway(ts);
          updateSandPlumes(ts);
          updateSandTrains(ts);
          updateSandTraffic(ts);
          updateSandPeople(ts);

          const hCell = game.worm[0];
          // Reactive floor (issue #62): deposit under the head (arena parity:
          if (isCyber && game.worm.length) sandTrail.deposit(game.worm[0].x, game.worm[0].y);
          const trailActive = sandTrail.update(ts, dt);
          if (trailActive || sandShadePrev) shadeSandFloor();
          sandShadePrev = trailActive;

          // District-boundary chime (issue #62): crossing the spawn district's
          if (hCell) {
            const dist = Math.hypot(hCell.x - cx, hCell.y - cz);
            const inside = districtIn === null ? dist < 40 : (districtIn ? dist < 41 : dist < 39);
            if (districtIn !== null && inside !== districtIn && tune.cues) sfx.play("district");
            districtIn = inside;
          }
        }
        const themePal = THEME_PALETTES[game.env.theme] || THEME_PALETTES.CYBER;
        const themeAtm = THEME_ATMOSPHERE[game.env.theme] || THEME_ATMOSPHERE.CYBER;
        let pal = themePal;
        // Mood morph: animate the blend toward the held severity palette (or
        if (moodK > 0.0005 || moodTargetK > 0) {
          moodK += (moodTargetK - moodK) * (1 - Math.exp(-dt * 2.4));
          if (moodTargetK === 0 && moodK < 0.002) moodK = 0;
          if (moodTargetK === 1 && moodK > 0.998) moodK = 1;
          const m = MOODS[moodId] || DREAM_MOODS[moodId];
          if (moodK > 0 && m) {
            pal = blendInto(palScratch, themePal, m.palette, moodK);
            blendInto(atmScratch, themeAtm, m.atmosphere, moodK);
            curAtm = atmScratch;
            applyMoodColors(pal, atmScratch);
          } else {
            curAtm = themeAtm;
            applyMoodColors(themePal, themeAtm);
          }
          // Live mood wash on the streamed floor (issue #62): the sand tiles
          if (sandOn || sandTintOn) updateSandMoodTint(sandOn ? moodK * tune.moodFloor : 0, sandOn && moodK > 0 && m ? m.palette.grid : null, themePal.grid);
          livePal = pal;
          updateCreatureGlow();
        }

        // Occupancy for per-block ambient occlusion: occupants darken their own
        if (!sandOn) {
          occ.fill(0);
          const mark = (x, y, v) => {
            if (x < 0 || x >= COLS || y < 0 || y >= ROWS) return;
            const i = y * COLS + x;
            if (v > occ[i]) occ[i] = v;
          };
          const markAll = (list) => {
            for (const o of list) {
              mark(o.x, o.y, 2);
              mark(o.x + 1, o.y, 1); mark(o.x - 1, o.y, 1);
              mark(o.x, o.y + 1, 1); mark(o.x, o.y - 1, 1);
            }
          };
          markAll(game.rocks);
          markAll(game.foods);
          markAll(game.worm);

          // CYBER reactive floor: decay the trail field, deposit under the head,
          // expand eat/death ripples as square wavefronts.
          if (isCyber) {
            const decay = Math.exp(-dt / 0.22);
            for (let i = 0; i < GROUND_N; i++) trailEnergy[i] = trailEnergy[i] > 0.004 ? trailEnergy[i] * decay : 0;
            if (game.worm.length) {
              const h0 = game.worm[0];
              if (h0.x >= 0 && h0.x < COLS && h0.y >= 0 && h0.y < ROWS) trailEnergy[h0.y * COLS + h0.x] = 1;
            }
            for (let r = ripples.length - 1; r >= 0; r--) {
              const rp = ripples[r];
              const rad = (ts - rp.t) / 90;
              if (rad > 5) { ripples.splice(r, 1); continue; }
              const ring = Math.max(1, Math.floor(rad));
              for (let dy = -ring; dy <= ring; dy++) {
                for (let dx = -ring; dx <= ring; dx++) {
                  if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
                  const gx = rp.x + dx, gy = rp.y + dy;
                  if (gx < 0 || gx >= COLS || gy < 0 || gy >= ROWS) continue;
                  const e = 1 - rad / 5;
                  if (e > trailEnergy[gy * COLS + gx]) trailEnergy[gy * COLS + gx] = e;
                }
              }
            }
          }

          for (let y = 0; y < ROWS; y++) {
            for (let x = 0; x < COLS; x++) {
              const i = y * COLS + x;
              tmpColor.copy(((x + y) & 1) ? gridB : gridA);
              const o = occ[i];
              if (o === 2) tmpColor.multiplyScalar(0.62);
              else if (o === 1) tmpColor.multiplyScalar(0.85);
              if (isCyber) {
                // Circuit traces + grates baked into the tile hash, plus the
                // worm's fading neon trail (hot near the head, cool as it dies).
                const hsh = ((x * 73856093) ^ (y * 19349663)) >>> 0;
                if ((hsh & 15) === 0) tmpColor.lerp(cyberTrace, 0.3);
                else if (hsh % 17 === 0) tmpColor.multiplyScalar(0.86);
                const te = trailEnergy[i];
                if (te > 0.01) tmpColor.lerp(cyberTrail, te * 0.55);
              }
              // Melt the outermost tiles toward the horizon color so the field
              // reads as an island in an open world rather than a boxed board.
              const edge = Math.min(x, COLS - 1 - x, y, ROWS - 1 - y);
              if (edge < 2) tmpColor.lerp(matHorizon.color, edge === 0 ? 0.55 : 0.25);
              ground.setColorAt(i, tmpColor);
            }
          }
          ground.instanceColor.needsUpdate = true;
        }

        // Worm: smooth-glide segments (snap on wrap teleport / reset).
        const n = game.worm.length;
        const glide = 1 - Math.exp(-dt * 16);
        // Issue #63 groundY hook: in sandbox, themes with a strata profile
        const strata = game.sandbox ? (sandboxSkin(game.env.theme).groundY || null) : null;
        const volcanic = game.env.theme === "VOLCANO";
        if (volcanic) {
          matSclera.color.setHex(0xfbbf24);
          matPupil.color.setHex(0x241722);
        }
        let bodyCount = 0;
        refreshPhaseFlags(); // phase-zone membership for this frame (pooled)
        for (let i = 0; i < n; i++) {
          const seg = game.worm[i];
          const tx = seg.x - cx, tz = seg.y - cz;
          const gy = strata ? groundYAt(game.seed, seg.x, seg.y, strata) : 0;
          let sp = segPos[i];
          if (!sp) {
            sp = segPos[i] = new THREE.Vector3(tx, gy, tz);
          } else if (Math.abs(sp.x - tx) > 2.2 || Math.abs(sp.z - tz) > 2.2) {
            sp.set(tx, gy, tz);
          } else {
            sp.x += (tx - sp.x) * glide;
            sp.z += (tz - sp.z) * glide;
            sp.y = gy;   // voxel steps read crisp; only x/z glide
          }

          if (i === 0) {
            head.position.set(sp.x, 0.475 + Math.sin(ts * 0.006) * 0.045 + sp.y, sp.z);
            headLight.position.set(head.position.x, head.position.y + 0.7, head.position.z);
            const d = DIRS[game.dirIdx];
            const targetYaw = Math.atan2(d.x, d.y);
            let dyaw = targetYaw - cam.headYaw;
            while (dyaw > Math.PI) dyaw -= Math.PI * 2;
            while (dyaw < -Math.PI) dyaw += Math.PI * 2;
            cam.headYaw += dyaw * (1 - Math.exp(-dt * 14));
            head.rotation.y = cam.headYaw;
            if (wormEerie) {
              // Jerky mechanical head-twitch: rapid tiny yaw/roll snaps that
              // cut back instantly — no easing, no rhythm.
              if (ts > headTwitchAt) {
                headTwitchUntil = ts + 90 + Math.random() * 90;
                headTwitchYaw = (Math.random() - 0.5) * 0.24;
                headTwitchRoll = (Math.random() - 0.5) * 0.16;
                headTwitchAt = ts + 1400 + Math.random() * 4200;
              }
              const ht = ts < headTwitchUntil;
              head.rotation.y += ht ? headTwitchYaw : 0;
              head.rotation.z = ht ? headTwitchRoll : 0;
              head.rotation.x = ht ? headTwitchRoll * 0.4 : 0;
              // Narrow flashlight beam along the heading + battery flicker
              // (stepped dropout sputter, never a smooth pulse).
              headSpot.position.set(head.position.x, head.position.y + 0.3, head.position.z);
              headSpot.target.position.set(
                head.position.x + Math.sin(cam.headYaw) * 9,
                head.position.y - 0.55,
                head.position.z + Math.cos(cam.headYaw) * 9);
              const bf = eerieHash((((ts * 0.016) | 0) * 17 + 3) | 0);
              headSpot.intensity = bf < 0.07 ? 7 : 52 + bf * 30;
            } else {
              if (head.rotation.z !== 0 || head.rotation.x !== 0) { head.rotation.z = 0; head.rotation.x = 0; }
              if (headSpot.intensity !== 0) headSpot.intensity = 0;
            }
            updateFace(ts, dt);
          } else if (bodyCount < BODY_MAX) {
            const t = i / Math.max(1, n - 1);
            const phased = !!phaseFlag[i];
            const smoothWorm = wormStyleOf(game.env.theme) === "smooth";
            if (smoothWorm) {
              const s = (0.90 - 0.42 * t) * (phased ? 0.88 : 1);
              const prev = segPos[i - 1] || sp;
              const segYaw = Math.atan2(prev.x - sp.x, prev.z - sp.z);
              const bob = Math.sin(ts * 0.0045 - i * 0.65) * 0.025;
              dummy.position.set(sp.x, s * 0.44 + sp.y + bob, sp.z);
              dummy.rotation.set(0, segYaw, 0);
              dummy.scale.set(s * 0.94, s * 0.84, s * 1.18);
              dummy.updateMatrix();
              body.setMatrixAt(bodyCount, dummy.matrix);
              // Porcelain-cream neck blending smoothly into celadon-jade body
              // with subtle kohaku coral koi dorsal accents.
              tmpColor.set(pal.body).multiplyScalar(1 - 0.28 * t);
              if (i <= 2) tmpColor.lerp(KOI_CREAM_C, i === 1 ? 0.42 : 0.18);
              else if (i % 4 === 2) tmpColor.lerp(KOI_MARK_C, 0.34);
            } else {
              const s = (0.84 - 0.3 * t) * (phased ? 0.88 : 1); // phase shrink reads as dissolving
              dummy.position.set(sp.x, s * 0.5 + sp.y, sp.z);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(s, s, s);
              dummy.updateMatrix();
              body.setMatrixAt(bodyCount, dummy.matrix);
              if (volcanic) {
                // A thin cooling shell split by a dorsal fissure and a molten belt.
                const prev = segPos[i - 1] || sp;
                dummy.rotation.y = Math.atan2(prev.x - sp.x, prev.z - sp.z);
                dummy.scale.set(s * 1.035, 0.075, s * 1.035);
                dummy.position.y = sp.y + s * 0.22;
                dummy.updateMatrix();
                emberSeams.setMatrixAt(bodyCount * 2, dummy.matrix);
                tmpColor.setHex(0xe86a2c);
                emberSeams.setColorAt(bodyCount * 2, tmpColor);
                dummy.scale.set(s * 0.24, 0.038, s * 0.85);
                dummy.position.y = sp.y + s;
                dummy.updateMatrix();
                emberSeams.setMatrixAt(bodyCount * 2 + 1, dummy.matrix);
                tmpColor.setHex(0xfbbf24).multiplyScalar(0.9 + 0.25 * Math.sin(ts * 0.003 - i));
                emberSeams.setColorAt(bodyCount * 2 + 1, tmpColor);
              }
              tmpColor.set(pal.body).multiplyScalar(1 - 0.45 * t);
            }
            // Animatronic pass: bruised tarnish over the glossy palette.
            if (wormEerie) tmpColor.lerp(EERIE_BODY_MUD, 0.82);
            if (phased) {
              if (game.env.theme === "CYBER" || game.env.theme === "MATRIX") {
                tmpColor.lerp(phaseTintC, 0.55).multiplyScalar(phaseCfg.bodyDim);
              } else {
                tmpColor.multiplyScalar(0.88);
              }
            }
            body.setColorAt(bodyCount, tmpColor);
            bodyCount++;
          }
        }
        emberSeams.count = volcanic ? bodyCount * 2 : 0;
        emberSeams.visible = emberSeams.count > 0;
        if (emberSeams.visible) {
          emberSeams.instanceMatrix.needsUpdate = true;
          emberSeams.instanceColor.needsUpdate = true;
        }
        body.count = bodyCount;
        body.instanceMatrix.needsUpdate = true;
        if (body.instanceColor) body.instanceColor.needsUpdate = true;
        // Phase-through ghosts ride the segments just placed (segPos fresh).
        updatePhaseGhosts(ts);

        // Ecosystem NPC worms (worm#67, sandbox only): the population shares
        let npcCount = 0;
        if (game.sandbox && game.eco) {
          for (const w of game.eco.worms) {
            if (!w.alive) continue;
            const len = w.segments.length;
            for (let i = 0; i < len && npcCount < NPC_MAX; i++) {
              const seg = w.segments[i];
              const isHead = i === 0;
              const t = i / Math.max(1, len - 1);
              const s = isHead ? 0.9 : 0.7 - 0.25 * t;
              dummy.position.set(seg.x - cx, s * 0.5 + (isHead ? 0.05 : 0), seg.y - cz);
              dummy.rotation.set(0, 0, 0);
              dummy.scale.set(s, s, s);
              dummy.updateMatrix();
              npcBody.setMatrixAt(npcCount, dummy.matrix);
              tmpColor.set(w.color);
              if (isHead) tmpColor.lerp(WHITE, 0.3);
              else tmpColor.multiplyScalar(1 - 0.35 * t);
              npcBody.setColorAt(npcCount, tmpColor);
              npcCount++;
            }
          }
        }
        // Named NPC Residents (worm#110, sandbox only): the named cast rides
        if (game.sandbox && game.residents && game.residents.residents) {
          for (const r of game.residents.residents) {
            if (npcCount >= NPC_MAX) break;
            const sheltering = r.state === "SHELTER";
            const busy = r.state === "VISIT" || r.state === "INVESTIGATE";
            const s = sheltering ? 0.62 : 0.8;
            dummy.position.set(r.pos.x - cx, s * 0.5 + (sheltering ? 0.02 : 0.06), r.pos.y - cz);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(s, sheltering ? s * 0.7 : s * 1.25, s);
            dummy.updateMatrix();
            npcBody.setMatrixAt(npcCount, dummy.matrix);
            tmpColor.set(r.color);
            if (r.archetype === "ANOMALY") {
              tmpColor.lerp(WHITE, 0.25 + 0.2 * Math.sin(ts * 0.004 + r.id));
            } else if (sheltering) {
              tmpColor.multiplyScalar(0.7);
            } else if (busy) {
              tmpColor.lerp(WHITE, 0.18);
            } else {
              tmpColor.lerp(WHITE, 0.3); // head-like brightening (eco parity)
            }
            npcBody.setColorAt(npcCount, tmpColor);
            npcCount++;
          }
        }
        npcBody.count = npcCount;
        npcBody.instanceMatrix.needsUpdate = true;
        if (npcBody.instanceColor) npcBody.instanceColor.needsUpdate = true;

        // Neural-link spine: pulsing energy strip along the worm's back.
        if (isCyber && bodyCount > 0) {
          const surge = ts < cyberRig.state.surgeUntil ? 0.8 : 0;
          let si = 0;
          for (let i = 1; i < n && si < BODY_MAX; i++) {
            const sp = segPos[i];
            if (!sp) continue;
            const t = i / Math.max(1, n - 1);
            const s = 0.84 - 0.3 * t;
            dummy.position.set(sp.x, s + 0.03 + sp.y, sp.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(0.14, 0.05, s * 0.62);
            dummy.updateMatrix();
            cyberRig.spine.setMatrixAt(si, dummy.matrix);
            if (wormEerie) {
              // Failing exposed wiring: dead stretches, sickly crimson /
              // pale-white flicker, rare overbright spark moments — stepped
              // hashes, never the smooth cyan wave.
              const hsh = eerieHash((((ts * 0.02 + i * 13) | 0) * 131 + i * 911) | 0);
              if (hsh < 0.5) tmpColor.setRGB(0.05, 0.07, 0.06);        // dead wire
              else if (hsh < 0.78) tmpColor.setRGB(0.5, 0.1, 0.12);    // sickly crimson
              else if (hsh < 0.95) tmpColor.setRGB(0.62, 0.66, 0.55);  // pale sickly white
              else tmpColor.setRGB(1.5, 1.45, 1.2);                    // spark arc
            } else {
              const wave = 0.3 + 0.7 * Math.max(0, Math.sin(ts * 0.006 - i * 0.55)) + surge;
              tmpColor.setRGB(0.13 * wave, 0.83 * wave, 0.93 * wave);
            }
            cyberRig.spine.setColorAt(si, tmpColor);
            si++;
          }
          cyberRig.spine.count = si;
          cyberRig.spine.instanceMatrix.needsUpdate = true;
          if (cyberRig.spine.instanceColor) cyberRig.spine.instanceColor.needsUpdate = true;
          // TURBO: the tail drags pink sparks.
          if (game.env.speed === "TURBO" && n > 2) {
            cyberRig.state.sparkTimer -= dt;
            if (cyberRig.state.sparkTimer <= 0) {
              cyberRig.state.sparkTimer = 0.07;
              const tail = game.worm[n - 1];
              burst(tail.x, tail.y, "#f472b6", 2, 0.6);
            }
          } else cyberRig.state.sparkTimer = 0;
        } else cyberRig.spine.count = 0;

        // Rocks: deterministic per-cell jitter so pillars never shimmer.
        let rockCount = 0;
        for (const r of game.rocks) {
          if (rockCount >= ROCK_MAX) break;
          const j = ((r.x * 31 + r.y * 17) % 7) / 7;
          dummy.position.set(r.x - cx, 0.55, r.y - cz);
          dummy.rotation.set(0, j * 0.8, 0);
          dummy.scale.set(0.82 + j * 0.12, 1.05 + j * 0.15, 0.82 + j * 0.12);
          dummy.updateMatrix();
          rocks.setMatrixAt(rockCount, dummy.matrix);
          rocks.setColorAt(rockCount, tmpColor.set(pal.rock).multiplyScalar(0.85 + j * 0.3));
          rockCount++;
        }
        rocks.count = rockCount;
        rocks.instanceMatrix.needsUpdate = true;
        if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;

        // Distance readability: zoomed out, the additive halos swallow the
        const far = Math.max(0, Math.min(1, (cam.dist - 26) / 26));
        matHead.emissiveIntensity = glowBase.head + far * 0.5;
        matBody.emissiveIntensity = glowBase.body + far * 0.28;
        matApple.emissiveIntensity = glowBase.apple * (1 + far * 1.3);
        matAppleLite.emissiveIntensity = glowBase.lite * (1 + far * 0.9);
        // Skin-tied ground light: glow themes (CYBER) pool light around the
        // roaming worm in sandbox; plain-skin themes stay unlit. EERIE dims
        // the far boost (chiaroscuro) but the sandbox pool still applies.
        headLight.intensity = glowBase.light + far * (wormEerie ? 2.5 : 9) + (game.sandbox ? sandboxSkin(game.env.theme).headLight : 0);

        // Fruit: registry-shaped voxel clusters (bob + spin + halo) rendered
        // through the per-role InstancedMeshes.
        const tws = hurricane.active ? hurricane.twisters : null;
        if (tws) {
          // Retire carries whose fruit was eaten/removed mid-carry.
          for (const c of carryState) {
            if (c.on && game.foods.indexOf(c.food) === -1) { c.on = false; c.food = null; }
          }
        } else {
          // Rig went inactive (weather/theme change): release everything.
          for (const c of carryState) { c.on = false; c.food = null; }
        }
        const roleCount = {};
        let fruitCount = 0;
        for (const f of game.foods) {
          if (fruitCount >= APPLE_MAX) break;
          const parts = FRUIT_SHAPES[f.shape] || FRUIT_SHAPES.apple;
          const pulse = 1 + Math.sin(ts * 0.006 + f.phase) * 0.12;
          const spin = ts * 0.0012 + f.phase;
          const cosS = Math.cos(spin), sinS = Math.sin(spin);
          let fx = f.x - cx, fz = f.y - cz;
          // Issue #63 groundY hook: fruit rides the cell's ground height in
          // sandbox; carried (tornado) fruit below goes airborne and
          // overrides fy, so it never double-counts the ground.
          let fy = Math.sin(ts * 0.004 + f.phase) * 0.05 + (strata ? groundYAt(game.seed, f.x, f.y, strata) : 0);
          // Tornado interaction: shake near a twister; sandbox twisters close
          // enough catch the fruit and carry it up the funnel to a new spot.
          let carried = null;
          if (tws) {
            for (const c of carryState) if (c.on && c.food === f) { carried = c; break; }
            if (!carried && game.sandbox) {
              for (let ti = 0; ti < tws.length; ti++) {
                const tw = tws[ti];
                const d = Math.hypot(fx - tw.x, fz - tw.z);
                if (d < FRUIT_CARRY_R) { carried = startCarry(f, tw, fx, fz, d); break; }
              }
            }
            if (carried) {
              const tw = carried.tw;
              const p = Math.min(1, carried.t / carried.dur);
              const ca = carried.ang + tw.spin * 2.2;
              const cR = carried.R * (1 - p * 0.6) + 0.35;
              fx = tw.x + Math.cos(ca) * cR;
              fz = tw.z + Math.sin(ca) * cR;
              fy = Math.pow(Math.sin(p * Math.PI), 0.7) * tw.h * 0.55 + 0.1;
              carried.t += dt;
              if (carried.t >= carried.dur) { dropCarried(carried, tw); carried = null; }
            } else {
              let shake = 0;
              for (let ti = 0; ti < tws.length; ti++) {
                const tw = tws[ti];
                const d = Math.hypot(fx - tw.x, fz - tw.z);
                if (d < FRUIT_SHAKE_R) shake = Math.max(shake, 1 - d / FRUIT_SHAKE_R);
              }
              if (shake > 0) {
                const j = shake * 0.16;
                fx += Math.sin(ts * 0.02 + f.phase * 7.3) * j;
                fz += Math.cos(ts * 0.023 + f.phase * 5.1) * j;
                fy += Math.sin(ts * 0.031 + f.phase * 3.7) * j * 0.5;
              }
            }
          }
          for (const [sx, sy, sz, ox, oy, oz, role] of parts) {
            const m = roleMeshes[role];
            const slot = roleCount[role] || 0;
            roleCount[role] = slot + 1;
            // Spin each part's offset around the fruit center, then pulse.
            const rx = (ox * cosS - oz * sinS) * pulse;
            const rz = (ox * sinS + oz * cosS) * pulse;
            dummy.position.set(fx + rx, fy + oy * pulse, fz + rz);
            dummy.rotation.set(0, spin, 0);
            dummy.scale.set(sx * pulse, sy * pulse, sz * pulse);
            dummy.updateMatrix();
            m.setMatrixAt(slot, dummy.matrix);
          }
          const g = glows[fruitCount];
          g.position.set(fx, fy + 0.35, fz);
          g.visible = true;
          const gs = (1.55 + Math.sin(ts * 0.006 + f.phase) * 0.25) * (1 - far * 0.42);
          g.scale.set(gs, gs, 1);
          fruitCount++;
        }
        for (const [role, m] of Object.entries(roleMeshes)) {
          m.count = roleCount[role] || 0;
          m.instanceMatrix.needsUpdate = true;
        }
        for (let i = fruitCount; i < APPLE_MAX; i++) glows[i].visible = false;
        glowMat.opacity = ((creatureGlow ? 0.85 : (fruitHaze ? 0.66 : 0.42)) + Math.sin(ts * 0.005) * 0.12) * (1 - far * 0.3);

        // Snow kick-up (worm#60 Layer C): a moving head churns loose snow
        // voxels behind it while the weather lays snow residue.
        if (segPos[0] && !game.gameOver) {
          const wk = WEATHER_REGISTRY[game.env.weather] || WEATHER_REGISTRY.CLEAR;
          if (wk.residue === "snow") {
            const hx = segPos[0].x, hz = segPos[0].z;
            if (!Number.isFinite(kickX)) { kickX = hx; kickZ = hz; }
            const kdx = hx - kickX, kdz = hz - kickZ;
            if (kdx * kdx + kdz * kdz > 0.25) {
              const kl = Math.sqrt(kdx * kdx + kdz * kdz) || 1;
              weatherFx.kickUp(hx, hz, -kdx / kl, -kdz / kl, 2);
              kickX = hx; kickZ = hz;
            }
          } else kickX = NaN;
        }
        updateDust(dt);
        updateMotes(dt, ts);
        updatePockets(dt, ts);
        weatherFx.update(dt, ts);
        debrisRig.update(dt, ts);   // worm#218: voxel debris physics + damage lane
        fireworks.update(dt);
        xmasFolk.update(dt, ts);   // issue #251: walking gingerbread residents (self-gating)
        arcticRig.update(dt, ts);  // issue #254: living arctic outpost (self-gating)
        xmasTrain.update(dt, ts);  // issue #250: the through train runs (self-gating)
        cityLife.update(dt, ts, hurricane.twisters);
        volcanoRig.update(dt, ts);
        gardenRig.update(dt, ts);   // worm#55: garden living layer (self-gating)
        gardenWorksRig.update(dt, ts);   // worm#188: GARDEN lantern-walk sequence (self-gating)
        cyberRig.update(dt, ts);
        cyberWorksRig.update(dt, ts);   // worm#179: worksite sequence (self-gating)
        cyberSiteRig.update(dt, ts, siteFrameState());   // worm#182: Sandbox landmark site (self-gating)
        gardenSiteRig.update(dt, ts, gardenSiteFrameState());   // worm#193: GARDEN cedar site (self-gating)
        arcologyRig.update(dt, ts, arcologyFrameState());   // worm#264: arcology massing (self-gating)
        headlandRig.update(dt, ts, headlandFrameState());   // worm#194: VOLCANO headland (self-gating)

        // Storm lightning: brief global intensity spike on a random timer,
        if (flashChance && ts > nextFlashAt) {
          weatherFlash = 1;
          nextFlashAt = ts + 2200 + Math.random() * 4800;
          weatherFx.fireBolt();
          postfx.jolt(0.45);   // bolt strike → brief glitch jolt (EERIE hook)
        }
        weatherFlash *= Math.exp(-dt * 8);
        if (curAtm) {
          const f = weatherFlash > 0.01 ? weatherFlash : 0;
          // Tuner overrides ride the same per-frame derivation (null = baseline).
          const ambBase = tune.ambI != null ? tune.ambI : curAtm.ambI;
          const sunBase = tune.sunI != null ? tune.sunI : curAtm.sunI;
          const fillBase = tune.fillI != null ? tune.fillI : curAtm.fillI;
          const gridDim = cityLife.lightDim();
          const effLightMul = lightMul * gridDim;
          ambient.intensity = ambBase * effLightMul * (1 + 2.8 * f);
          sun.intensity = sunBase * effLightMul * (1 + 1.2 * f);
          // EERIE / CYBER weather blackout: the district fill sags with the grid crush.
          if (fillMul !== 1 || gridDim !== 1) fillLight.intensity = fillBase * fillMul * gridDim;
          // Carry fill rides the flash too: bolt strikes lift the far
          // (non-magenta) side along with the rest of the scene.
          wetFill.intensity = wetFillI * effLightMul * (1 + 1.6 * f);
          // Rare deep-crimson emergency wash (brokenCity): irregular timer,
          const aw = effectiveWeather(game.env.theme, game.env.weather);
          const tSec = ts * 0.001;
          const fx = game.sandbox ? cam.target.x : 0;
          const fz = game.sandbox ? cam.target.z : 0;
          if (aw.auroraLight) {
            // Refined cyan <-> magenta breathing matching CYBER's palette
            // (emerald <-> violet in non-CYBER themes): tasteful split lighting
            // and gentle whole-scene breath without washing out the city.
            const isCyber = game.env.theme === "CYBER";
            const breath = 0.5 + 0.5 * Math.sin(tSec * 0.55);
            const sway = Math.sin(tSec * 0.32) * 0.34;
            const cA = Math.cos(sway), sA = Math.sin(sway);
            auroraL.position.set(fx + (-22 * cA - -12 * sA), 14, fz + (-22 * sA + -12 * cA));
            auroraL.target.position.set(fx, 0, fz);
            auroraR.position.set(fx + (22 * cA - 12 * sA), 12, fz + (22 * sA + 12 * cA));
            auroraR.target.position.set(fx, 0, fz);
            if (isCyber) {
              auroraL.color.set(0x22d3ee);
              auroraR.color.set(0xec4899);
              dynColA.set(0x091628); dynColB.set(0x1b0d26);
            } else {
              auroraL.color.set(0x10b981);
              auroraR.color.set(0xa855f7);
              dynColA.set(0x081a18); dynColB.set(0x180e28);
            }
            auroraL.intensity = 0.85 + 0.75 * breath;
            auroraR.intensity = 0.85 + 0.75 * (1 - breath);
            if (!tune.fogColor) {
              dynColMix.copy(dynColA).lerp(dynColB, breath);
              clearColor.copy(dynColMix);
              scene.fog.color.copy(dynColMix);
              renderer.setClearColor(clearColor, 1);
            }
            if (!tune.ambColor) {
              dynColA.set(isCyber ? 0x67e8f9 : 0x34d399);
              dynColB.set(isCyber ? 0xf472b6 : 0xc084fc);
              ambient.color.copy(dynColA).lerp(dynColB, breath);
            }
            dynColA.set(isCyber ? 0x0e4d64 : 0x065f46);
            dynColB.set(isCyber ? 0x631742 : 0x581c87);
            dynColMix.copy(dynColA).lerp(dynColB, breath);
            const eBreath = 0.06 + 0.07 * (0.5 + 0.5 * Math.sin(tSec * 1.1));
            matGround.emissive.copy(dynColMix);
            matGround.emissiveIntensity = eBreath;
            matHorizon.emissive.copy(dynColMix);
            matHorizon.emissiveIntensity = eBreath * 0.6;
            matSand.emissive.copy(dynColMix);
            matSand.emissiveIntensity = eBreath * 0.75;
            wetFill.color.copy(isCyber ? dynColA.set(0x22d3ee) : dynColA.set(0x10b981))
              .lerp(isCyber ? dynColB.set(0xec4899) : dynColB.set(0xa855f7), 1 - breath);
          } else if (aw.fireflyGlow) {
            // Moody twilight firefly lighting: CYBER uses cyan/magenta primary
            // wash with subtle golden highlight so it harmonizes with the city;
            // non-CYBER themes keep classic warm golden twilight.
            const isCyber = game.env.theme === "CYBER";
            const pulseL = 0.5 + 0.5 * Math.sin(tSec * 1.1);
            const pulseR = 0.5 + 0.5 * Math.cos(tSec * 0.85 + 1.1);
            auroraL.position.set(fx - 16, 11, fz - 14);
            auroraL.target.position.set(fx, 0, fz);
            auroraR.position.set(fx + 16, 10, fz + 14);
            auroraR.target.position.set(fx, 0, fz);
            if (isCyber) {
              auroraL.color.set(0x22d3ee);
              auroraR.color.set(0xec4899);
              auroraL.intensity = 1.15 + 0.55 * pulseL;
              auroraR.intensity = 1.05 + 0.55 * pulseR;
              dynColA.set(0x0e5b73); dynColB.set(0x701a4a);
              dynColMix.copy(dynColA).lerp(dynColB, pulseL);
              matGround.emissive.copy(dynColMix);
              matSand.emissive.copy(dynColMix);
              wetFill.color.set(0xfde047);
            } else {
              auroraL.color.set(0xfde047);
              auroraR.color.set(0xf59e0b);
              auroraL.intensity = 1.25 + 0.65 * pulseL;
              auroraR.intensity = 1.00 + 0.55 * pulseR;
              matGround.emissive.set(0x854d0e);
              matSand.emissive.set(0x854d0e);
              wetFill.color.set(0xfde047);
            }
            const ePulse = 0.14 + 0.08 * pulseL;
            matGround.emissiveIntensity = ePulse;
            matSand.emissiveIntensity = ePulse * 0.85;
          } else if (aw.emberFurnace) {
            // Smoldering volcanic furnace flicker across opposing building faces
            const flick = 0.5 + 0.5 * Math.sin(tSec * 5.8) * Math.cos(tSec * 2.9);
            const flick2 = 0.5 + 0.5 * Math.sin(tSec * 4.1 + 1.6);
            auroraL.position.set(fx - 18, 12, fz - 16);
            auroraL.target.position.set(fx, 0, fz);
            auroraR.position.set(fx + 18, 10, fz + 16);
            auroraR.target.position.set(fx, 0, fz);
            auroraL.color.set(0xff6a2a);
            auroraR.color.set(0xef4444);
            auroraL.intensity = 1.85 + 0.85 * flick;
            auroraR.intensity = 1.35 + 0.65 * flick2;
            const eFlick = 0.26 + 0.14 * flick;
            matGround.emissiveIntensity = eFlick;
            matSand.emissiveIntensity = eFlick * 0.92;
          } else if (aw.meteorLoom) {
            // Steady sky-light from the distant background rock: the theme's
            const ms = meteorStyle(game.env.theme);
            const shimmer = 0.5 + 0.5 * Math.sin(tSec * 1.6);
            auroraL.position.set(fx - 26, 18, fz - 32);
            auroraL.target.position.set(fx, 0, fz);
            auroraR.position.set(fx + 18, 10, fz + 16);
            auroraR.target.position.set(fx, 0, fz);
            auroraL.color.set(ms.loomL);
            auroraR.color.set(ms.loomR);
            auroraL.intensity = ms.loomLBase + ms.loomLAmp * shimmer;
            auroraR.intensity = ms.loomRBase + ms.loomRAmp * (ms.loomRAlt ? 1 - shimmer : shimmer);
            if (ms.loomEmisBlend > 0) {
              dynColA.set(ms.loomEmisA); dynColB.set(ms.loomEmisB);
              dynColMix.copy(dynColA).lerp(dynColB, shimmer * ms.loomEmisBlend);
              matGround.emissive.copy(dynColMix);
              matSand.emissive.copy(dynColMix);
            } else {
              matGround.emissive.set(ms.loomEmisA);
              matSand.emissive.set(ms.loomEmisA);
            }
            const eHeat = ms.loomEmisBase + ms.loomEmisAmp * shimmer;
            matGround.emissiveIntensity = eHeat;
            matSand.emissiveIntensity = eHeat * ms.loomEmisSandK;
          } else if (auroraL.intensity !== 0 || auroraR.intensity !== 0) {
            auroraL.intensity = 0;
            auroraR.intensity = 0;
          }
          // ARCTIC polar day/night cycle: grade the sky, fog and lights from
          // the shared cycle clock; sun/moon discs are drawn by the arctic rig.
          const arcticCycleOn = !!(game.env.theme === "ARCTIC" && !game.sandbox
            && game.env.weather !== "AURORA" && game.env.weather !== "METEORS");
          if (arcticCycleOn) {
            const w = effectiveWeather(game.env.theme, game.env.weather);
            const look = arcticDayNow(ts);
            clearColor.copy(tintOf(livePal.bg));
            if (w.colorBlend && w.fogColor) clearColor.lerp(tintOf(w.fogColor), w.colorBlend);
            clearColor.lerp(tintOf(look.nightBg), look.night * 0.94);
            if (look.twilight > 0.02) clearColor.lerp(tintOf(look.duskBg), look.twilight * 0.5);
            scene.fog.color.copy(clearColor);
            renderer.setClearColor(clearColor, 1);
            ambient.color.set(curAtm.amb).lerp(tintOf(look.ambColor), 0.75);
            sun.color.set(curAtm.sun).lerp(tintOf(look.sunColor), 0.85);
            fillLight.color.set(curAtm.fill).lerp(tintOf(look.fillColor), 0.7);
            ambient.intensity *= look.dayMul;
            sun.intensity *= look.sunMul;
            fillLight.intensity *= look.fillMul;
            scene.fog.density = baseFog * (w.fogMul || 1) * (1 + look.night * 0.2);
            if (tune.fogDensity != null) scene.fog.density = tune.fogDensity;
            arcticCycleWasOn = true;
          } else if (arcticCycleWasOn) {
            arcticCycleWasOn = false;
            applySceneColors(livePal, curAtm);
            const w = effectiveWeather(game.env.theme, game.env.weather);
            scene.fog.density = baseFog * (w.fogMul || 1);
            if (tune.fogDensity != null) scene.fog.density = tune.fogDensity;
          }
          if (strobeOn) {
            if (ts > nextStrobeAt) {
              strobeEnv = 1;
              postfx.jolt(0.9);   // power-surge glitch jolt (EERIE horror hook)
              nextStrobeAt = ts + 5200 + Math.random() * 9800;
            }
            strobeEnv *= Math.exp(-dt * 5.5);
            strobeLight.intensity = strobeEnv * 2.6;
          } else if (strobeLight.intensity !== 0) {
            strobeLight.intensity = 0;
          }
        }
        // District sky deck stays behind in sandbox (see applySandboxMode):
        // re-homed to the camera focus it reads as a dark ring at the world's
        // edge.
        if (!game.sandbox) skyClouds.update(dt, ts, weatherFlash);
        hurricane.update(dt, ts, weatherFlash);

        // Camera (worm#120/#122): the ownership machine decides who writes the
        const camOwnerNow = camOwner.frame(performance.now());
        // worm#122 reconciliation: Free Cam taking over ends the Observe
        if (observeSession.active && camOwnerNow === CAMERA_OWNER.FREE) {
          observeSession.exit(performance.now());
          // worm#122: display-space cam.dist must not leak into Free Cam.
          restorePreObservePose();
          // worm#125 (A6): the session ended — its story episode ends with it.
          storyEpisode = null;
        }
        if (camOwnerNow === CAMERA_OWNER.FOCUS) {
          const ff = camOwner.focus;
          const fx = ff.x, fz = ff.z;
          if (sandOn) {
            // Infinite world: the focused cell is always reachable.
            tmpVec.set(fx, 0.4, fz);
          } else {
            const clampX = COLS / 2 - 5, clampZ = ROWS / 2 - 3.5;
            tmpVec.set(
              Math.max(-clampX, Math.min(clampX, fx)),
              0.4,
              Math.max(-clampZ, Math.min(clampZ, fz)));
          }
          cam.target.lerp(tmpVec, 1 - Math.exp(-dt * 4.2));
        } else if (camOwnerNow === CAMERA_OWNER.FOLLOW && n > 0 && segPos[0]) {
          if (sandOn) {
            // Infinite world: follow the head anywhere — no board clamp.
            tmpVec.set(segPos[0].x, 0.4, segPos[0].z);
          } else {
            const clampX = COLS / 2 - 5, clampZ = ROWS / 2 - 3.5;
            tmpVec.set(
              Math.max(-clampX, Math.min(clampX, segPos[0].x)),
              0.4,
              Math.max(-clampZ, Math.min(clampZ, segPos[0].z)));
          }
          cam.target.lerp(tmpVec, 1 - Math.exp(-dt * 3.2));
        } else if (camOwnerNow === CAMERA_OWNER.OBSERVE) {
          // Observe (worm#122): the seeded shot planner commands this frame's
          const storyNow = performance.now();
          const storyWk = storyWorldKey();
          const storyMotion = !(reducedMql && reducedMql.matches);
          if (storyEpisode && (storyEpisode.worldKey !== storyWk
            || !storyMotion
            || storyNow - storyEpisode.grantedAt > STORY_EPISODE_MS
            || !storySubjectLive(storyEpisode))) {
            if (!storyEpisode.applied) storyFollow.release(storyNow);
            storyEpisode = null;
          }
          if (!storyEpisode && storyFollow.pending > 0 && storyMotion) {
            const grant = storyFollow.motivation(storyNow, { worldKey: storyWk, subjects: storySubjects() });
            if (grant) {
              let filmable = false;
              if (grant.kind === "weather") {
                filmable = storyFrontWeather() === grant.weather && storyInWindow(grant.x, grant.y);
              }
              if (filmable) {
                storyEpisode = {
                  subjectId: grant.id,
                  kind: grant.kind,
                  weather: grant.weather ?? null,
                  ax: grant.x,
                  ay: grant.y,
                  worldKey: storyWk,
                  grantedAt: storyNow,
                  applied: false,
                };
              } else {
                // Off-window or no-longer-live: refund the grant so an
                // un-filmable story cannot eat the motivation budget.
                storyFollow.release(storyNow);
              }
            }
          }
          // worm#192 (H7): feed the confirmed landmark pose stream to the
          // site watch — the same poses the site rigs consume. While an
          // Observe session owns the camera this runs every frame; a gap
          // (takeover / hidden tab) re-baselines silently inside the watch.
          const sitePose = game.landmarkView && typeof game.landmarkView.pose === "function"
            ? game.landmarkView.pose() : null;
          if (sitePose) siteWatch.observePose(sitePose, performance.now());
          const storyCands = observeCandidates();
          if (storyEpisode && storyMotion) {
            const sc = storyCandidate(storyEpisode);
            if (sc) storyCands.push(sc);
          }
          const shot = observeSession.frame({
            t: ts / 1000,
            aspect: camera.aspect,
            motion: reducedMql && reducedMql.matches ? MOTION.REDUCED : MOTION.FULL,
            pose: { azimuth: cam.az, elevation: cam.el, distance: cam.dist, target: cam.target },
            candidates: storyCands,
            motivation: storyEpisode && storyMotion ? { id: storyEpisode.subjectId } : null,
          });
          if (shot) {
            cam.az = shot.azimuth;
            cam.el = shot.elevation;   // planner-bounded to [CAM_EL_MIN, CAM_EL_MAX]
            cam.dist = shot.distance;  // planner-bounded to [distMin, finalDistMax]
            cam.target.set(shot.target.x, shot.target.y, shot.target.z);
            // worm#192 (H7): feed the planner's resolved target so a framed
            // generation stays a valid candidate while the shot still resolves
            // to it — the planner drops any target that leaves the candidate
            // list (subject integrity + HOLD/FOLLOW retention), so excluding
            // the site the instant it is marked framed would reframe away
            // mid-shot and the frame hint would never ease. Read-only feedback.
            siteWatch.observeShotTarget(shot.targetId);
            // worm#192 (H7): the selection resolved to the loaded-site
            // candidate — mark the generation framed so each live change is
            // framed at most once ("occasionally", never habitual).
            if (lastSiteCandidate && shot.targetId === lastSiteCandidate.id) {
              siteWatch.observeFramed(lastSiteCandidate.id);
            }
            // worm#125 (A6): episode lifecycle — the story is "told" once the
            // planner's selection resolves to its subject, and done once the
            // schedule moves on to the next subject.
            if (storyEpisode) {
              if (!storyEpisode.applied) {
                if (shot.targetId === storyEpisode.subjectId) storyEpisode.applied = true;
              } else if (shot.targetId !== storyEpisode.subjectId) {
                storyEpisode = null;
              }
            }
          }
        }
        // Free-roam pan: shift the target along the camera's screen plane.
        if (panDX || panDY) {
          const k = cam.dist * 0.0016;
          panRight.setFromMatrixColumn(camera.matrixWorld, 0);
          panUp.setFromMatrixColumn(camera.matrixWorld, 1);
          cam.target.addScaledVector(panRight, -panDX * k);
          cam.target.addScaledVector(panUp, panDY * k);
          clampTarget();
          panDX = 0; panDY = 0;
        }
        // One final pose application per frame (worm#120): shake decay,
        applyCameraPose(dt, camOwnerNow !== CAMERA_OWNER.OBSERVE,
          camOwnerNow === CAMERA_OWNER.OBSERVE ? 0.5 : 1);

        // Post-processing (worm#60): weather/mood grading sync + composed
        // render. Bypasses to a plain renderer.render under software GL /
        // missing WebGL2 / ?postfx=0 / runtime pipeline failure.
        postfx.sync(game.env.weather, moodId, moodK);
        postfx.render(scene, camera, dt);
      }

      function dispose() {
        postfx.dispose();
        renderer.dispose();
        for (const m of [matGround, matWall, matRock, matBody, matHead, matKoiCrest, matApple, matAppleLite, matStem, matAppleStem, matLeaf, matGold, matDust, matMote, matPocketCone, matPocketFlake, matHorizon, matSclera, matPupil, matMouth, matSand, matSandGlow, matTowerCut, matCap, matPlume, matGarden, matGardenGlow, glowMat, ...decorMats, ...cyberRig.mats, ...cyberWorksRig.mats, ...cityLife.mats, ...gardenRig.mats, ...gardenWorksRig.mats, ...volcanoRig.mats, ...fireworks.mats, ...skyClouds.mats, ...hurricane.mats, ...weatherFx.mats]) m.dispose();
        releaseIslandBatches();
        volcanoRig.dispose();
        volcanoKit.dispose();
        emberSeams.material.dispose();
        emberSeams.dispose();
        hurricane.dispose();
        debrisRig.dispose();   // worm#218: voxel debris pool + instanced mesh
        cyberSiteRig.dispose();   // worm#182: landmark site rig (owns + frees its own materials)
        gardenSiteRig.dispose();   // worm#193: cedar site rig (owns + frees its own materials)
        arcologyRig.dispose();   // worm#264: arcology massing rig (owns + frees its own materials)
        headlandRig.dispose();   // worm#194: VOLCANO headland rig (owns + frees its own materials)
        box.dispose();
        smoothHeadGeo.dispose();
        smoothBodyGeo.dispose();
        smoothCrestGeo.dispose();
        pocketConeGeo.dispose();
        scleraGeo.dispose();
        pupilGeo.dispose();
        mouthGeo.dispose();
        horizon.geometry.dispose();
        glowTex.dispose();
      }

      // worm#122: the viewer's camera pose before Observe, restored on exit so
      // leaving the cinematic hands back the previous zoom/framing.
      let preObservePose = null;
      function restorePreObservePose() {
        if (!preObservePose) return;
        cam.az = preObservePose.az;
        cam.el = preObservePose.el;
        cam.dist = preObservePose.dist;
        cam.target.set(preObservePose.target.x, preObservePose.target.y, preObservePose.target.z);
        preObservePose = null;
      }
      applyWorldLook();
      return {
        ready: true, renderer, scene, camera,
        render, resize, burst, death, chew, dispose,
        snapSegments: () => { segPos.length = 0; },
        get fps() { return fps; },
        get shake() { return camShake.amplitude; },
        get freeCam() { return camOwner.free; },
        // worm#122: Free Cam and Observe are mutually exclusive camera states
        // — taking Free Cam while Observe runs ends the cinematic session
        // (the ownership machine retires the flag; the session follows).
        toggleFreeCam() {
          if (observeSession.active) {
            // worm#122: Free Cam taking over ends the cinematic — retire the
            // owner, end the session and hand the framing back first: cam.dist
            // is display-space under Observe, logical for every other owner.
            const now = performance.now();
            camOwner.setObserve(false, now);
            observeSession.exit(now);
            restorePreObservePose();
          }
          camOwner.setFree(!camOwner.free, performance.now());
          return camOwner.free;
        },
        // Observe (worm#122): enter/exit the seeded cinematic shot session.
        setObserve(on) {
          const want = !!on;
          if (want === observeSession.active) return observeSession.active;
          const now = performance.now();
          if (want) {
            // worm#122: remember the viewer's pose so exit restores their zoom.
            preObservePose = {
              az: cam.az, el: cam.el, dist: cam.dist,
              target: { x: cam.target.x, y: cam.target.y, z: cam.target.z },
            };
            observeSession.enter(now);
            camOwner.setObserve(true, now);
            // worm#122: the planner's pose contract is display space (its
            cam.dist *= Math.max(1, 1.45 / Math.max(0.4, camera.aspect));
          } else {
            camOwner.setObserve(false, now);
            observeSession.exit(now);
            // worm#122: hand the previous framing back (the planner may have
            // pulled out to its wide cap); head-follow re-aims the target.
            restorePreObservePose();
            // worm#125 (A6): the session ended — its story episode ends with
            // it (grants keep their cooldown pacing; re-entry stays paced).
            storyEpisode = null;
          }
          return observeSession.active;
        },
        get observe() { return observeSession.active; },
        // worm#122 probe: session + planner + live pose for the visual-smoke
        // harness and dev tools. Frozen plain data; null-safe when inactive.
        observeDebug() {
          const snap = observeSession.snapshot();
          return Object.freeze({
            active: snap.active,
            owner: camOwner.owner,
            lastEvent: snap.lastEvent,
            events: snap.events,
            shotId: snap.planner ? snap.planner.shotId : null,
            phase: snap.planner ? snap.planner.phase : null,
            targetId: snap.planner ? snap.planner.targetId : null,
            motion: snap.planner ? snap.planner.motion : null,
            internalT: snap.planner ? snap.planner.internalT : null,
            pose: Object.freeze({
              az: cam.az, el: cam.el, dist: cam.dist,
              target: Object.freeze({ x: cam.target.x, y: cam.target.y, z: cam.target.z }),
            }),
          });
        },
        // worm#124: read-only signature-shot probe — the last collected bounded
        signatureDebug() {
          return Object.freeze({
            active: observeSession.snapshot().active,
            generation: sigGeneration,
            candidates: lastSigCandidates,
          });
        },
        // worm#192 (H7): read-only loaded-site watch probe — stable site
        // identity, generation, live-change counters and the last published
        // bounded candidate (frozen plain data). Null-safe probe for the
        // headless evidence harness.
        siteDebug() {
          return Object.freeze({
            active: observeSession.snapshot().active,
            ...siteWatch.snapshot(),
          });
        },
        // worm#125 (A6): push seam — game.js offers live resident milestones
        storyEvent(evt) {
          const ev = evt && typeof evt === "object" ? evt : {};
          const wk = storyWorldKey();
          return storyFollow.offer({
            ...ev,
            worldKey: typeof ev.worldKey === "string" && ev.worldKey.length > 0 ? ev.worldKey : wk,
          }, performance.now());
        },
        // worm#125 (A6): clear stories — world switch, replay seek, theme hop.
        // Queue, dedup memory and the live episode all go; a rewind never
        // carries stories from the run it left.
        storyClear(reason) {
          storyFollow.clear(performance.now(), String(reason || "clear"));
          storyEpisode = null;
          // worm#192 (H7): the watch re-baselines too — a rewind never carries
          // site news from the run it left.
          siteWatch.reset(String(reason || "clear"));
          return true;
        },
        // worm#125 (A6) probe: story queue + live episode + world identity —
        // frozen plain data for the headless acceptance harness and dev tools.
        storyDebug() {
          return Object.freeze({
            active: observeSession.snapshot().active,
            worldKey: storyWorldKey(),
            episode: storyEpisode ? Object.freeze({ ...storyEpisode }) : null,
            queue: storyFollow.snapshot(),
          });
        },
        // worm#120: synchronous theme-hop hook. applyWorld() calls this the
        onThemeHop() {
          lastCamTheme = game.env.theme;
          camOwner.themeHop(performance.now());
          // worm#122: trace the world change for the observe probe.
          observeSession.onWorldEvent(OBSERVE_EVENT.HOP, performance.now());
          // worm#125 (A6): the world's identity changed — stories from the
          storyFollow.clear(performance.now(), "theme-hop");
          storyEpisode = null;
          // worm#192 (H7): a new world's site is a first contact — history.
          siteWatch.reset("theme-hop");
        },
        // Living World Feed (worm#109): click-to-focus camera jump — pans the
        focusCell(x, y, ms = 6000) {
          const fx = +x, fz = +y;
          if (!Number.isFinite(fx) || !Number.isFinite(fz)) return false;
          camOwner.focusCell(fx - cx, fz - cz, Math.max(0, Math.floor(+ms) || 0), performance.now());
          return true;
        },
        get feedFocusActive() { return focusActive(); },
        // worm#120 read-only probes: the single owner of this frame, a frozen
        get cameraOwner() { return camOwner.owner; },
        get cameraPose() {
          return Object.freeze({
            owner: camOwner.owner,
            free: camOwner.free,
            target: Object.freeze({ x: cam.target.x, y: cam.target.y, z: cam.target.z }),
            az: cam.az, el: cam.el, dist: cam.dist,
          });
        },
        get cameraOwnerState() { return camOwner.snapshot(); },
        get camDist() { return cam.dist; },
        // worm#264 (P1 massing study): test-only camera pose seam — writes the
        setCamPose(pose) {
          const p = pose || {};
          if (Number.isFinite(p.az)) cam.az = p.az;
          if (Number.isFinite(p.el)) cam.el = Math.max(CAM_EL_MIN, Math.min(CAM_EL_MAX, p.el));
          if (Number.isFinite(p.dist)) cam.dist = Math.max(9, Math.min(60, p.dist));
          if (Array.isArray(p.target) && p.target.length === 3 && p.target.every(Number.isFinite)) {
            // QA beauty-shot seam: hold free cam on an authored world point so
            // close-ups of a specific landmark are not pulled back to the worm.
            if (!camOwner.free) camOwner.setFree(true, performance.now());
            cam.target.set(p.target[0], p.target[1], p.target[2]);
          }
          return { az: cam.az, el: cam.el, dist: cam.dist };
        },
        // worm#198 read-only probe: live instance count of the shared NPC pool
        // (eco worms + named residents). Lets headless checks prove that a
        // gated lane allocates ZERO instances when off.
        get npcPoolCount() { return npcBody.count; },
        setClouds(on) { skyClouds.setCloudsEnabled(on); return skyClouds.cloudsEnabled; },
        get cloudsOn() { return skyClouds.group.visible || skyClouds.gardenCloudGroup.visible; },
        setCutawayEnabled,
        get cutawayEnabled() { return cutawayEnabled; },
        get headPos() { return segPos[0] ? [+segPos[0].x.toFixed(2), +segPos[0].z.toFixed(2)] : null; },
        get clearColorHex() { return "#" + clearColor.getHexString(); },
        get wallsVisible() { return walls.visible; },
        get weather() { return game.env.weather; },
        // Weather particle getters delegate to the multi-layer rig (worm#60);
        // the public contract (names + hex format) is unchanged for HUD/probes.
        get rainAlive() { return weatherFx.precipCount(); },
        get rainColorHex() { return weatherFx.precipColorHex(); },
        get blizzardAlive() { return weatherFx.blizzardCount(); },
        get gustAlive() { return weatherFx.sheetCount(); },
        get pocketsAlive() { return pocketGroup.visible ? pocketState.length : 0; },
        get decorFogOn() { return decorFogOn; },
        get headGlow() { return matHead.emissiveIntensity; },
        get headColorHex() { return matHead.color.getHexString(); },
        get foodGlow() { return matApple.emissiveIntensity; },
        get headLightI() { return headLight.intensity; },
        get dustAlive() { let c = 0; for (const p of dustState) if (p.alive) c++; return c; },
        get cyberVisible() { return cyberRig.group.visible; },
        get cyberHeadVisible() { return cyberRig.headRig.visible; },
        get spineCount() { return cyberRig.spine.count; },
        get reticleCount() { return cyberRig.reticles.count; },
        get portalsVisible() { return cyberRig.portalGroup.visible; },
        get trailAlive() { let c = 0; for (let i = 0; i < GROUND_N; i++) if (trailEnergy[i] > 0.01) c++; return c; },
        get fruitCarried() { let c = 0; for (const e of carryState) if (e.on) c++; return c; },
        weatherFxDebug: () => weatherFx.debug(),
        // worm#218 voxel debris probe: pool census, active weather profile,
        // damage-lane writes and the deterministic state digest.
        debrisDebug: () => debrisRig.debug(),
        // worm#204 × worm#218: spawn a visible voxel debris + spark burst
        // where the main worm grazed/damaged a building in sandbox mode.
        wormImpact: (gx, height, gz, large) => {
          if (debrisRig) debrisRig.wormImpact(gx + 0.5 - cx, height, gz + 0.5 - cz, !!large);
        },
        // Live tuner + post-processing surface (worm#60 ?tune=1 / Shift+G).
        applyTune, getTune,
        postfxDebug: () => postfx.debug(),
        fxJolt: (s) => { postfx.jolt(s || 0.6); },
        // EERIE broken-city probe: windows dropping/surging + signs dead.
        cityFxDebug: () => cityLife.debug(),
        // worm#179 worksite-sequence probe: animated hoist state + the
        // confirmed-pose digest it renders (null seq before first hydration).
        cyberWorksDebug: () => cyberWorksRig.debug(),
        cyberSiteDebug: () => cyberSiteRig.debug(),
        // worm#193 GARDEN cedar-site probe: anchor binding + lifetime census
        // (same shape as the CYBER landmark-site probe above).
        gardenSiteDebug: () => gardenSiteRig.debug(),
        // worm#194 VOLCANO headland probe: anchor binding + lifetime census
        // (same shape as the GARDEN cedar-site probe above).
        headlandDebug: () => headlandRig.debug(),
        // worm#264 arcology massing probes: rig lifecycle census + honest
        arcologyDebug: () => arcologyRig.debug(),
        arcologyScreen: () => arcologyScreenMetrics(),
        // The deterministic anchor for the current generation (theme/seed/arch)
        // — computed on demand, independent of window gating. The evidence
        // harness teleports the viewer here; the landmark never moves.
        arcologyAnchor: () => arcologyAnchorFor(),
        // worm#194: the deterministic VOLCANO headland anchor for the current
        // generation — computed on demand, independent of window gating. The
        // evidence harness teleports the viewer here; the headland never moves.
        volcanoHeadlandAnchor: () => headlandAnchorFor(),
        // Zen-garden probe (worm#55): living-layer census + snow cover.
        gardenDebug: () => gardenRig.debug(),
        // worm#188 (J4) GARDEN lantern-walk probe: rig lifecycle + the
        // confirmed-pose digest it renders (null seq before first hydration).
        gardenWorksDebug: () => gardenWorksRig.debug(),
        volcanoDebug: () => ({ ...volcanoRig.debug(), kit: volcanoKit.debug(), seams: emberSeams.count, baked: builtDecor }),
        // issue #252: christmas village anchor pool census for headless tests.
        xmasDebug: () => {
          const pool = (p) => ({ n: p.n, len: p.length });
          return {
            firs: pool(christmasAnchors.firs),
            station: pool(christmasAnchors.station),
            chalets: pool(christmasAnchors.chalets),
            stalls: pool(christmasAnchors.stalls),
            ponds: pool(christmasAnchors.ponds),
            lanterns: pool(christmasAnchors.lanterns),
            snowmen: pool(christmasAnchors.snowmen),
            tracks: pool(christmasAnchors.tracks),
          };
        },
        // issue #256: streamed arctic anchor probe (live counts vs capacity).
        arcticDebug: () => {
          const pool = (p) => ({ n: p.n, len: p.length });
          return {
            gen: arcticAnchors.gen,
            cableUpper: pool(arcticAnchors.cableUpper),
            cableLower: pool(arcticAnchors.cableLower),
            dome: pool(arcticAnchors.dome),
            floes: pool(arcticAnchors.floes),
            chimneys: pool(arcticAnchors.chimneys),
            beacon: pool(arcticAnchors.beacon),
          };
        },
        // EERIE animatronic-worm probe: pass state + light/material swaps.
        wormDebug: () => ({
          eerie: wormEerie,
          bodyRough: +matBody.roughness.toFixed(3),
          bodyMetal: +matBody.metalness.toFixed(3),
          headRough: +matHead.roughness.toFixed(3),
          headColor: "#" + matHead.color.getHexString(),
          headEm: +matHead.emissiveIntensity.toFixed(3),
          bodyEm: +matBody.emissiveIntensity.toFixed(3),
          spotI: +headSpot.intensity.toFixed(2),
          spotColor: "#" + headSpot.color.getHexString(),
          pointI: +headLight.intensity.toFixed(2),
          scleraColor: "#" + matSclera.color.getHexString(),
          pupilColor: "#" + matPupil.color.getHexString(),
          mouthScaleX: +mouth.scale.x.toFixed(3),
          headRoll: +head.rotation.z.toFixed(3),
        }),
        // Surface-treatment probe: the material response the current weather
        // applies (wet sheen / lava tint / softer snow), for headless checks.
        sheenParams: () => ({
          rough: +matGround.roughness.toFixed(3),
          metal: +matGround.metalness.toFixed(3),
          horizonRough: +matHorizon.roughness.toFixed(3),
          decorRough: decorMats.length ? +decorMats[0].roughness.toFixed(3) : null,
          groundEmissive: "#" + matGround.emissive.getHexString(),
          // Carry-fill light state (far-side emphasis), for headless probes.
          fillI: +wetFill.intensity.toFixed(3),
          fillColor: "#" + wetFill.color.getHexString(),
          // Fruit haze treatment (fog readability + wet sheen), for headless probes.
          fruitHaze,
          creatureGlow,
          fruitFogPunch: !matApple.fog,
          wormFogPunch: !matBody.fog,
          appleEmissive: +matApple.emissiveIntensity.toFixed(3),
          appleRough: +matApple.roughness.toFixed(3),
          appleMetal: +matApple.metalness.toFixed(3),
          haloFogPunch: !glowMat.fog,
        }),
        setMood(id) {
          // Dream-event sweeps (worm#67) ride the same blend machinery as
          if (id !== null && !MOODS[id] && !DREAM_MOODS[id]) return false;
          moodId = id;
          moodTargetK = id ? (DREAM_MOODS[id] && !MOODS[id] ? DREAM_MOOD_INTENSITY : 1) : 0;
          return moodId;
        },
        get mood() { return { id: moodId, k: +moodK.toFixed(3) }; },
        // Sandbox observability (HUD stats + headless probes).
        sandboxDebug() {
          const h = game.worm[0] || null;
          refreshPhaseFlags(); // always-fresh phase state for probes/HUD
          let cut = 0;
          for (let t = 0; t < towerCount; t++) if (cutMark[t]) cut++;
          let structCut = 0;
          for (let t = 0; t < structSlotCount; t++) if (structCutMark[t]) structCut++;
          return {
            on: !!game.sandbox,
            seed: game.seed,
            head: h ? { x: h.x, y: h.y } : null,
            chunks: sandStream ? sandStream.stats() : null,
            window: SAND_WIN,
            origin: { x: sandOX, y: sandOY },   // streamed-window centre cell (camera focus, issue #57)
            blocks: sandBlocks.count,
            props: sandGlow.count,
            overlayCells: sandOvCount,          // World Scribe (worm#66)
            // Per-world architecture (worm#83): resolved spec + structures
            // drawn in the last streamed-window rebuild.
            arch: game.arch ? game.arch.id : null,
            structures: { towers: structCount, landmarks: landmarkCount, cut: structCut },
            chronicle: game.chron && game.chron.stats ? game.chron.stats() : null,
            wallsVisible: walls.visible,
            groundVisible: ground.visible,
            phasing: phaseIdx.length,
            phaseMode: sandboxSkin(game.env.theme).phase.mode,
            phaseCells: phaseCells,
            ghostsVisible: phaseGhostCount,
            // Reactive floor + ambient cues (issue #62 observability).
            trail: sandTrail.stats(),
            cues: sfx.cueState(),
            districtIn,
            // District layer (worm#61): obstacles preset, streamed tower
            // census + holographic cutaway count, street-vent plume census.
            obstacles: game.env.obstacles || null,
            districts: towerCount > 0 || ventCount > 0,
            towers: towerCount,
            towersCut: cut,
            vents: ventCount,
            plumes: sandPlumes.count,
            windows: sandWindows.count,   // lit facade windows (worm#86)
            strips: sandStrips.count,     // bands + beacons + antenna tips + signs (worm#86)
            towerKits: sandTowers.count,  // body tiers + antenna masts (worm#86)
            cars: sandCars.count,         // parked cars + cabins (worm#86)
            people: sandPeople.count,     // pedestrians (worm#86)
            cables: sandCables.count,     // overhead wire spans (worm#86)
            trains: sandTrains.count,     // monorail cars (worm#86)
            carLights: sandCarLights.count, // parked-car head/tail strips (worm#86)
            lamps: sandLamps.count,       // curb lamp poles + heads (worm#86)
            marks: sandMarks.count,       // lane dashes (worm#86)
            traffic: sandTraffic.count,   // moving ground traffic (worm#86)
          };
        },
      };
    }

    async function initVoxel3D() {
      let THREE;
      try {
        THREE = await loadThree();
      } catch (e) {
        return { ok: false, reason: "3D lib unreachable" };
      }
      try {
        voxel3D = createVoxelRenderer(THREE);
      } catch (e) {
        voxel3D = null;
        return { ok: false, reason: "WebGL unavailable" };
      }
      return { ok: true };
    }

    function fallbackTo2D(reason) {
      rendererMode = "2d";
      if (voxel3D) {
        try { voxel3D.dispose(); } catch (e) {}
        voxel3D = null;
      }
      document.getElementById("game-canvas").style.display = "block";
      document.getElementById("voxel-canvas").style.display = "none";
      setRendererBadge("2D · " + reason);
      resizeCanvas();
      resetGame();
      showToast("3D renderer unavailable (" + reason + ") — using 2D canvas");
    }

    async function pickRenderer() {
      if (RENDERER_QUERY === "2d") {
        rendererMode = "2d";
        setRendererBadge("2D");
        return;
      }
      const res = await initVoxel3D();
      if (res.ok) {
        rendererMode = "3d";
        document.getElementById("game-canvas").style.display = "none";
        const vc = document.getElementById("voxel-canvas");
        vc.style.display = "block";
        vc.addEventListener("webglcontextlost", (e) => {
          e.preventDefault();
          fallbackTo2D("context lost");
        });
        setRendererBadge("VOXEL 3D");
      } else {
        rendererMode = "2d";
        setRendererBadge("2D · " + res.reason);
      }
    }

    // Small test/observability hook (headless verification, no game impact).
export { rendererMode, voxel3D, loadThree, createVoxelRenderer, initVoxel3D, pickRenderer };
