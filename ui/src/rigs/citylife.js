// CYBER city life: monorail trains, sky + ground traffic, hover drones,
// beacon pulse and billboard flicker. Layout from decor/cyber.js.
// Also carries the EERIE "broken city" treatment (Dusk: "horror version of
// cyberpunk"): a broken-power-grid state machine — long dead stretches,
// harsh ballast sputters, surge arcs, static-panel deaths, rooftop spark
// shorts — gated on the weather's brokenCity flag, allocation-free per
// frame, springing back to the EXACT decor baseline on weather change.
import { CITY, cityBlocks, cityDead, cityFlicker, cityHazards, citySnow, cityState, cityWindows } from '../decor/cyber.js';
import { WEATHER_REGISTRY } from '../data.js';
import { createBlizzardGrid } from '../blizzard-grid.js';

export function createCityLife(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor, cx, cz, tune } = ctx;
    // ---- CYBER city life: monorail trains, sky traffic, hover drones ----
    // Persistent rigs gated to the CYBER theme (count/visible = 0 elsewhere),
    // same pattern as the fireworks rig. Layout lives in CITY above.
    const trainMatCY = new THREE.MeshBasicMaterial({ color: "#22d3ee", fog: false });
    const trainMatPK = new THREE.MeshBasicMaterial({ color: "#ec4899", fog: false });
    const trailMatCY = new THREE.MeshBasicMaterial({ color: "#22d3ee", fog: false, transparent: true, opacity: 0.3 });
    const trailMatPK = new THREE.MeshBasicMaterial({ color: "#ec4899", fog: false, transparent: true, opacity: 0.3 });
    // Train vocabulary: dark steel body, bright window bands, accent skirt,
    // cab noses on BOTH ends (shuttle reads correctly when the ping-pong
    // reverses), roof units, bogies and a pantograph on the middle car.
    const trainBodyMat = new THREE.MeshBasicMaterial({ color: "#141d3c", fog: false });
    const trainWinMat = new THREE.MeshBasicMaterial({ color: "#dff6ff", fog: false });
    const trainRoofMat = new THREE.MeshBasicMaterial({ color: "#0e1530", fog: false });
    const trainDarkMat = new THREE.MeshBasicMaterial({ color: "#0a0f1e", fog: false });
    const trainHeadMat = new THREE.MeshBasicMaterial({ color: "#fef9c3", fog: false });
    const addPart = (g, mat, x, y, z, sx, sy, sz) => {
      const m = new THREE.Mesh(box, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      g.add(m);
    };
    function buildTrain(accentMat) {
      const g = new THREE.Group();
      for (const cx of [-1.16, 0, 1.16]) {
        addPart(g, trainBodyMat, cx, 0, 0, 1.02, 0.34, 0.36);       // car body
        addPart(g, trainWinMat, cx, 0.05, 0.185, 0.78, 0.11, 0.02); // window band
        addPart(g, trainWinMat, cx, 0.05, -0.185, 0.78, 0.11, 0.02);
        addPart(g, accentMat, cx, -0.145, 0, 1.02, 0.055, 0.38);    // skirt stripe
        addPart(g, trainRoofMat, cx, 0.2, 0, 0.6, 0.06, 0.26);      // roof unit
        addPart(g, trainDarkMat, cx, -0.205, 0, 0.44, 0.07, 0.22);  // bogies
      }
      addPart(g, accentMat, 0, 0.255, 0, 0.14, 0.05, 0.08);         // pantograph
      for (const end of [1, -1]) {                                   // cab noses
        addPart(g, trainBodyMat, end * 1.78, -0.02, 0, 0.22, 0.26, 0.3);
        addPart(g, trainHeadMat, end * 1.9, 0.03, 0, 0.05, 0.09, 0.2);
      }
      return g;
    }
    const trainA = buildTrain(trainMatCY);   // runs x (far monorail)
    const trainB = buildTrain(trainMatPK);   // runs z (side monorail)
    trainB.rotation.y = Math.PI / 2;
    const trailA = new THREE.Mesh(box, trailMatCY); trailA.scale.set(5.2, 0.16, 0.16);
    const trailB = new THREE.Mesh(box, trailMatPK); trailB.scale.set(0.16, 0.16, 5.2);
    scene.add(trainA, trailA, trainB, trailB);

    const CAR_N = 15;
    const carMat = new THREE.MeshBasicMaterial({ fog: false });
    const cars = new THREE.InstancedMesh(box, carMat, CAR_N);
    cars.frustumCulled = false;
    cars.count = 0;
    scene.add(cars);
    const CAR_LANES = [
      { axis: "x", y: 8.6, off: -11.5, speed: 4.6, dir: 1, span: 30 },
      { axis: "x", y: 10.4, off: 13.5, speed: 3.1, dir: -1, span: 30 },
      { axis: "z", y: 7.2, off: -15.5, speed: 3.8, dir: 1, span: 26 },
    ];
    const CAR_COLORS = ["#22d3ee", "#6366f1", "#ec4899", "#22d3ee", "#818cf8", "#22d3ee"];
    const carState = Array.from({ length: CAR_N }, (_, i) => {
      const lane = i % CAR_LANES.length;
      const span = CAR_LANES[lane].span;
      return { lane, s: -span + ((i * 7.31) % (2 * span)) };
    });
    for (let i = 0; i < CAR_N; i++) cars.setColorAt(i, tmpColor.set(CAR_COLORS[i % CAR_COLORS.length]));

    // Sky-car detail: the body is the simple block (ground traffic keeps that
    // read), but the hover lanes get a glass canopy up front, an additive
    // thruster glow at the tail and a fin cap — detail that makes them stand
    // out against the skyline without touching the ground-car simplicity.
    const canopyMat = new THREE.MeshBasicMaterial({ color: "#bae6fd", fog: false });
    const thrusterMat = new THREE.MeshBasicMaterial({
      color: "#7dd3fc", fog: false, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const canopies = new THREE.InstancedMesh(box, canopyMat, CAR_N);
    const thrusters = new THREE.InstancedMesh(box, thrusterMat, CAR_N);
    const fins = new THREE.InstancedMesh(box, carMat, CAR_N);  // body color, own draw
    canopies.frustumCulled = false;
    thrusters.frustumCulled = false;
    fins.frustumCulled = false;
    canopies.count = 0;
    thrusters.count = 0;
    fins.count = 0;
    scene.add(canopies, thrusters, fins);
    for (let i = 0; i < CAR_N; i++) fins.setColorAt(i, tmpColor.set(CAR_COLORS[i % CAR_COLORS.length]));

    // Ground traffic — the street-level flow that gives the city its depth
    // (roads + cars at the bottom of the frame). Lanes wrap at lo/hi so cars
    // never drive off the pavement; the avenue lane ducks under the torii.
    const GCAR_N = 20;
    const gcarMat = new THREE.MeshBasicMaterial({ fog: false });
    const gcars = new THREE.InstancedMesh(box, gcarMat, GCAR_N);
    gcars.frustumCulled = false;
    gcars.count = 0;
    scene.add(gcars);
    const GCAR_LANES = [
      { axis: "x", y: -0.28, off: 12.6, speed: 3.4, dir: 1, lo: -14.5, hi: 14.5 },
      { axis: "x", y: -0.28, off: -10.9, speed: 2.9, dir: -1, lo: -20, hi: 20 },
      { axis: "z", y: -0.28, off: 5.5, speed: 2.6, dir: -1, lo: -22, hi: -10 },
      { axis: "z", y: -0.28, off: 16.5, speed: 3.0, dir: 1, lo: -12.4, hi: 11.9 },
      { axis: "z", y: -0.28, off: -12.9, speed: 2.7, dir: -1, lo: -10.2, hi: 11.9 },
    ];
    const GCAR_COLORS = ["#22d3ee", "#ec4899", "#f8fafc", "#6366f1", "#22d3ee", "#ec4899", "#9be7ff"];
    const gcarState = Array.from({ length: GCAR_N }, (_, i) => {
      const lane = i % GCAR_LANES.length;
      const ln = GCAR_LANES[lane];
      return { lane, s: ln.lo + ((i * 5.77) % (ln.hi - ln.lo)) };
    });
    for (let i = 0; i < GCAR_N; i++) gcars.setColorAt(i, tmpColor.set(GCAR_COLORS[i % GCAR_COLORS.length]));

    // Snow-buried car caps (worm#219): envelop ground & sky cars as SNOWSTORM deepens.
    const carSnowMat = new THREE.MeshStandardMaterial({
      color: 0xf1f5f9, emissive: 0xcbd5e1, emissiveIntensity: 0.22, roughness: 0.85, metalness: 0.02,
    });
    const gcarSnowMesh = new THREE.InstancedMesh(box, carSnowMat, GCAR_N);
    const carSnowMesh = new THREE.InstancedMesh(box, carSnowMat, CAR_N);
    gcarSnowMesh.frustumCulled = false;
    carSnowMesh.frustumCulled = false;
    gcarSnowMesh.count = 0;
    carSnowMesh.count = 0;
    scene.add(gcarSnowMesh, carSnowMesh);

    // Grid icicles (worm#219): hanging ice spears along building/grid ledges during SNOW/SNOWSTORM.
    const ICICLE_MAX = 180;
    const icicleGeo = THREE.ConeGeometry ? new THREE.ConeGeometry(0.055, 0.38, 5) : box;
    const icicleMat = new THREE.MeshStandardMaterial({
      color: 0xdbeafe, emissive: 0x60a5fa, emissiveIntensity: 0.18,
      roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.85,
    });
    const icicleMesh = new THREE.InstancedMesh(icicleGeo, icicleMat, ICICLE_MAX);
    icicleMesh.frustumCulled = false;
    icicleMesh.count = 0;
    scene.add(icicleMesh);

    // Ripped-out grid utility poles (worm#219): hurled through the air by HURRICANE funnels.
    const POLE_N = 16;
    const poleGeo = THREE.CylinderGeometry ? new THREE.CylinderGeometry(0.045, 0.065, 1.85, 6) : box;
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.72, metalness: 0.48 });
    const poleTipMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, toneMapped: false });
    const hurrPoleMesh = new THREE.InstancedMesh(poleGeo, poleMat, POLE_N);
    const hurrPoleTipMesh = new THREE.InstancedMesh(box, poleTipMat, POLE_N);
    hurrPoleMesh.frustumCulled = false;
    hurrPoleTipMesh.frustumCulled = false;
    hurrPoleMesh.count = 0;
    hurrPoleTipMesh.count = 0;
    scene.add(hurrPoleMesh, hurrPoleTipMesh);

    const DRONE_POS = [[-13.5, 12.9, -19], [14.5, 7.9, -16], [-17, 6.4, 11.5]];
    const droneMats = [
      new THREE.MeshBasicMaterial({ color: "#f43f5e", fog: false }),
      new THREE.MeshBasicMaterial({ color: "#22d3ee", fog: false }),
      new THREE.MeshBasicMaterial({ color: "#ec4899", fog: false }),
    ];
    const drones = DRONE_POS.map(([dx, dy, dz], i) => {
      const m = new THREE.Mesh(box, droneMats[i]);
      m.position.set(dx, dy, dz);
      m.scale.setScalar(0.24);
      scene.add(m);
      return m;
    });

    // ---- Pedestrians: the sidewalks get life. Small voxel figures patrol
    // the street shoulders and duck through doors — walk, shrink into the
    // building, reappear at the far end. Covers the Flats plus the west
    // and east streets so every side of the board has foot traffic. ----
    const PED_N = 30;
    const PED_SEGS = [
      { axis: "z", off: -7.05, lo: 12.2, hi: 22.2, doors: [14.7, 16.9] },   // S1 west shoulder
      { axis: "z", off: -4.95, lo: 12.2, hi: 22.2, doors: [14.5] },         // S1 east shoulder
      { axis: "x", off: 17.55, lo: -13.5, hi: 7.5, doors: [-0.4, 7.7] },    // S2 north shoulder
      { axis: "x", off: 19.45, lo: -13.5, hi: 7.5, doors: [-11.5, -8.6, 2.2] }, // S2 south shoulder
      { axis: "x", off: 11.75, lo: -13, hi: 13, doors: [-10.2] },           // cross street, north walk
      { axis: "x", off: 13.5, lo: -13, hi: 13, doors: [-2.7] },             // cross street, south walk
      { axis: "z", off: 1.65, lo: 13.0, hi: 17.4, doors: [17.1] },          // S3 spur, west shoulder
      { axis: "z", off: -13.9, lo: -9.5, hi: 11.5, doors: [-4.8, 4.4, 7.6] }, // west street
      { axis: "z", off: 17.6, lo: -11.5, hi: 11.5, doors: [-4.2, 2.8] },    // east street
    ];
    const PED_JACKETS = ["#22d3ee", "#ec4899", "#f59e0b", "#6366f1", "#4ade80", "#e2e8f0", "#f97316"];
    const PED_HEADS = ["#c9b394", "#8d6e56", "#d9c6a8"];
    // Rooftop patrols: the hobby gear up there (gardens, dishes, tanks) reads
    // as activity when someone actually moves across the roof. Spots are the
    // reachable Flats + mid-rise roofs, chosen clear of the gear clusters.
    const RPED_SPOTS = [
      { axis: "x", y: 4.9, off: 14.85, lo: -10.8, hi: -9.7 },    // R1 water-tower roof
      { axis: "z", y: 1.8, off: -7.8, lo: 16.2, hi: 17.6 },      // R3 warehouse roof
      { axis: "x", y: 3.1, off: 15.0, lo: -3.5, hi: -1.9 },      // R6 garden roof
      { axis: "x", y: 3.7, off: 16.75, lo: 7.4, hi: 8.6 },       // R8 tank roof
      { axis: "x", y: 2.99, off: 21.0, lo: 0.0, hi: 1.8 },       // R10 garage deck
      { axis: "z", y: 8.5, off: -15.0, lo: -14.9, hi: -13.1 },   // west mid-rise roof
    ];
    const RPED_N = RPED_SPOTS.length;
    const PED_TOTAL = PED_N + RPED_N;
    const pedMat = new THREE.MeshBasicMaterial({ fog: false });
    const pedHeadMat = new THREE.MeshBasicMaterial({ fog: false });
    const pedBodies = new THREE.InstancedMesh(box, pedMat, PED_TOTAL);
    const pedHeads = new THREE.InstancedMesh(box, pedHeadMat, PED_TOTAL);
    pedBodies.frustumCulled = false;
    pedHeads.frustumCulled = false;
    pedBodies.count = 0;
    pedHeads.count = 0;
    scene.add(pedBodies, pedHeads);
    const pedState = Array.from({ length: PED_N }, (_, i) => {
      const seg = PED_SEGS[i % PED_SEGS.length];
      const door = seg.doors.length ? seg.doors[(i * 3 + 1) % seg.doors.length] : null;
      return {
        seg, door,
        s: seg.lo + ((i * 6.13) % (seg.hi - seg.lo)),
        speed: 0.55 + ((i * 17) % 10) * 0.06,
        dir: i % 2 ? 1 : -1,
        state: 0, t: 0, cool: 1.5, pause: 1.5 + ((i * 7) % 10) * 0.25,
        phase: i * 1.7,
      };
    });
    // Roof patrols keep their own state list — the spot shape differs from
    // the street segments (roof y, no doors), so sharing pedState would only
    // muddy the types.
    const rpedState = RPED_SPOTS.map((spot, i) => ({
      spot,
      s: spot.lo + (spot.hi - spot.lo) * 0.35,
      speed: 0.28 + ((i * 13) % 7) * 0.05,
      dir: i % 2 ? 1 : -1,
      phase: i * 2.3,
    }));
    for (let i = 0; i < PED_TOTAL; i++) {
      pedBodies.setColorAt(i, tmpColor.set(PED_JACKETS[i % PED_JACKETS.length]));
      pedHeads.setColorAt(i, tmpColor.set(PED_HEADS[i % PED_HEADS.length]));
    }


    // ---- EERIE "broken city" treatment ---------------------------------
    // Dusk: eerie should turn the whole cybertown into "a horror version of
    // cyberpunk" — a BROKEN POWER GRID, not disco blinking (the old smooth
    // sine flicker was rejected: "rhythmic blinking over a normal city").
    // Gated on WEATHER_REGISTRY.brokenCity + CYBER theme. Per-window/sign/
    // lamp STATE MACHINES run long dead stretches (70-85% fully dark), harsh
    // irregular ballast sputters, and rare overbright surge arcs that snap
    // back to black; the old flicker survives only as sub-effect envelopes
    // inside the sputter/surge states. Allocation-free per frame; switching
    // weather away restores the EXACT decor baseline (window colors one-shot,
    // sign/hazard intensities recomputed from base every frame, static-panel
    // intensities restored one-shot).
    let eerieGen = -1;          // cityWindows.gen last synced
    let eerieApplied = false;   // modified colors currently on the meshes
    let eerieDropped = 0;       // debug: windows sputtering/surging this frame
    let eerieDead = 0;          // debug: windows/signs fully dead this frame
    let brownAt = 0, brownUntil = 0;   // district brownout scheduling
    const winHash = (i) => {
      const h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
      return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
    };
    // Broken-grid state machine: 0=dead (long), 1=sputter (harsh 2-4 frame
    // ballast stutter), 2=surge arc (overbright, snaps to black), 3=weak
    // (emergency glow, stepped hum). Timers in seconds; Math.random fires
    // only on transitions (cold path) so per-frame cost stays flat.
    const GRID_DEAD = 0, GRID_SPUTTER = 1, GRID_SURGE = 2, GRID_WEAK = 3;
    function gridSeed(st) {
      const h = Math.random();
      st.mode = h < 0.7 ? GRID_DEAD : h < 0.88 ? GRID_WEAK : h < 0.97 ? GRID_SPUTTER : GRID_SURGE;
      st.t = 0.05 + Math.random() * 4;
      return st;
    }
    function gridStep(st, dt) {
      st.t -= dt;
      if (st.t > 0) return st.mode;
      const r = Math.random();
      if (st.mode === GRID_DEAD) {
        if (r < 0.12) { st.mode = GRID_SPUTTER; st.t = 0.09 + Math.random() * 0.3; }
        else if (r < 0.18) { st.mode = GRID_SURGE; st.t = 0.06 + Math.random() * 0.12; }
        else if (r < 0.4) { st.mode = GRID_WEAK; st.t = 1.4 + Math.random() * 3.6; }
        else st.t = 1.3 + Math.random() * 5.0;               // stay dead (long)
      } else if (st.mode === GRID_SPUTTER) {
        st.mode = Math.random() < 0.42 ? GRID_WEAK : GRID_DEAD;
        st.t = st.mode === GRID_WEAK ? 0.7 + Math.random() * 2.6 : 1.1 + Math.random() * 4.2;
      } else if (st.mode === GRID_SURGE) {
        st.mode = GRID_DEAD; st.t = 2.4 + Math.random() * 7.0;  // snap back to black
      } else {                                                  // WEAK
        if (r < 0.16) { st.mode = GRID_SPUTTER; st.t = 0.08 + Math.random() * 0.26; }
        else if (r < 0.21) { st.mode = GRID_SURGE; st.t = 0.06 + Math.random() * 0.1; }
        else if (r < 0.55) st.t = 1.0 + Math.random() * 3.2;    // keep humming
        else { st.mode = GRID_DEAD; st.t = 1.4 + Math.random() * 4.6; }
      }
      return st.mode;
    }
    // Per-frame brightness for a grid state — stepped hashes only, never a
    // smooth sine. seed decorrelates neighbours so nothing blinks in rhythm.
    function gridGain(mode, ts, seed) {
      if (mode === GRID_DEAD) return 0.02;
      if (mode === GRID_SURGE) {
        const s = ((ts * 0.06 + seed * 17) | 0) & 1;   // 2-step arc waver
        return s ? 2.6 : 1.7;
      }
      if (mode === GRID_SPUTTER) {
        const s = ((ts * 0.022 + seed * 29) | 0) & 3;  // harsh 4-step stutter
        return s === 1 ? 1.15 : s === 3 ? 0.85 : 0.06;
      }
      return 0.16 + 0.2 * winHash((seed * 131 + ((ts * 0.011) | 0)) | 0);  // stepped hum
    }
    // Short-circuit sparks: brief additive bursts popping off dying rooftops
    // when the grid shorts. Fixed pool, zero per-frame allocation.
    const SPARK_N = 28;
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xffd9a0, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const sparks = new THREE.InstancedMesh(box, sparkMat, SPARK_N);
    sparks.frustumCulled = false;
    sparks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sparks.count = 0;
    scene.add(sparks);
    const sparkState = Array.from({ length: SPARK_N }, () => ({
      alive: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1,
    }));
    let sparkAt = 0.6;
    // One-shot springback: rewrite the exact decor baseline colors + static
    // panel intensities, and kill the spark pool.
    function restoreCityWindows() {
      for (const e of cityWindows.meshes) {
        const arr = e.mesh.instanceColor && e.mesh.instanceColor.array;
        if (!arr) continue;
        arr.set(e.base);
        e.mesh.instanceColor.needsUpdate = true;
      }
      for (const d of cityDead) d.m.emissiveIntensity = d.base;
      for (let i = 0; i < SPARK_N; i++) sparkState[i].alive = false;
      sparks.count = 0;
      sparks.instanceMatrix.needsUpdate = true;
      eerieApplied = false;
    }

    // ---- CYBER blizzard grid blackout (worm#219) ------------------------
    // SNOWSTORM's gridBlackout flag drives a PROGRESSIVE failure of the
    // whole CYBER electrical grid through the pure blizzard-grid core
    // (src/blizzard-grid.js): cold ramps over BG_RAMP_S s, circuits drop
    // out as severity crosses their seeded threshold (brownout flicker →
    // hard cut at the cold peak), and when the front clears the grid
    // recovers on a staggered restore ramp back to the EXACT decor
    // baseline. Circuit space maps positionally: window instances first
    // (each window is one circuit), then billboard flicker materials,
    // hazard strobes, and the static dead-able sign/lamp materials.
    // Allocation-free per frame; EERIE owns the grid when it's active, so
    // the two passes never write the same surface in the same frame.
    const bgrid = createBlizzardGrid({ seed: (game.seed | 0) ^ 0xb117ed });
    let bgridGen = -1;             // cityWindows.gen the circuit layout belongs to
    let bgridLayout = null;        // { winOffsets[], flickerAt, hazardAt, deadAt, total }
    let blizzardApplied = false;   // grid-modified colors/intensities on the meshes
    let blizzardPending = false;   // clock stepped this frame; apply after the flicker loops
    let lastBlizzard = false;      // edge detection for storm start/end

    function syncBlizzardLayout() {
      const winOffsets = [];
      let total = 0;
      for (const e of cityWindows.meshes) { winOffsets.push(total); total += e.count; }
      const flickerAt = total; total += cityFlicker.length;
      const hazardAt = total; total += cityHazards.length;
      const deadAt = total; total += cityDead.length;
      bgrid.ensureCircuits(total);
      bgridLayout = { winOffsets, flickerAt, hazardAt, deadAt, total };
      bgridGen = cityWindows.gen;
    }

    function applyBlizzardGrid(ts) {
      if (cityWindows.gen !== bgridGen) syncBlizzardLayout();
      const L = bgridLayout;
      // Window grids: per-instance dropout — the failure front sweeps the
      // skyline window-by-window as the cold deepens.
      for (let mi = 0; mi < cityWindows.meshes.length; mi++) {
        const e = cityWindows.meshes[mi];
        const ic = e.mesh.instanceColor;
        if (!ic) continue;
        const arr = ic.array, base = e.base, n = e.count;
        const off = L.winOffsets[mi];
        for (let i = 0; i < n; i++) {
          const g = bgrid.gain(off + i, ts);
          const j = i * 3;
          arr[j] = base[j] * g;
          arr[j + 1] = base[j + 1] * g;
          arr[j + 2] = base[j + 2] * g;
        }
        ic.needsUpdate = true;
      }
      // Billboards + hazard strobes: the normal loops rewrote intensities
      // from base this frame — the grid multiplies on top and vanishes on
      // restore (no persistent state).
      for (let i = 0; i < cityFlicker.length; i++) {
        cityFlicker[i].m.emissiveIntensity *= bgrid.gain(L.flickerAt + i, ts);
      }
      for (let i = 0; i < cityHazards.length; i++) {
        cityHazards[i].m.emissiveIntensity *= bgrid.gain(L.hazardAt + i, ts);
      }
      // Static sign/lamp dead-ables (no per-frame writer): rewritten from
      // base, restored one-shot below. At deep blizzard severity (>0.45),
      // ~6% of dead-ables + hazards sputter on dim emergency battery.
      const sev = bgrid.severity();
      for (let i = 0; i < cityDead.length; i++) {
        const d = cityDead[i];
        let g = bgrid.gain(L.deadAt + i, ts);
        if (sev > 0.45 && g <= 0.03 && (i % 16) === 0) {
          // Slow backup-battery sag (~0.3 Hz, no rapid strobe).
          const sput = 0.5 + 0.5 * Math.sin(ts * 0.0018 + i * 1.9);
          g = 0.08 + 0.20 * sput;
        }
        d.m.emissiveIntensity = d.base * g;
      }
      if (sev > 0.45 && cityState.beaconMat) {
        const bp = 0.5 + 0.5 * Math.sin(ts * 0.0015);
        cityState.beaconMat.emissiveIntensity = 0.06 + 0.24 * bp;
      }
    }

    // Storm/Hurricane power-sag brownout (worm#219): slow rolling sags (< 0.5 Hz)
    // where buildings gently dim and power down rather than rapid flashing.
    let stormApplied = false;
    function applyStormBrownout(ts) {
      if (cityWindows.gen !== bgridGen) syncBlizzardLayout();
      for (let mi = 0; mi < cityWindows.meshes.length; mi++) {
        const e = cityWindows.meshes[mi];
        const ic = e.mesh.instanceColor;
        if (!ic) continue;
        const arr = ic.array, base = e.base, n = e.count;
        for (let i = 0; i < n; i++) {
          const wave = Math.sin(ts * 0.00055 + i * 0.37 + mi * 1.9);
          const sag = 0.5 + 0.5 * Math.sin(ts * 0.00095 + i * 1.3);
          const g = wave < -0.15 ? 0.08 + 0.10 * sag : 0.45 + 0.42 * sag;
          const j = i * 3;
          arr[j] = base[j] * g;
          arr[j + 1] = base[j + 1] * g;
          arr[j + 2] = base[j + 2] * g;
        }
        ic.needsUpdate = true;
      }
      for (let i = 0; i < cityFlicker.length; i++) {
        const sag = 0.5 + 0.5 * Math.sin(ts * 0.0008 + i * 1.7);
        cityFlicker[i].m.emissiveIntensity *= 0.20 + 0.60 * sag;
      }
      for (let i = 0; i < cityDead.length; i++) {
        const d = cityDead[i];
        const wave = Math.sin(ts * 0.00065 + i * 2.1);
        d.m.emissiveIntensity = d.base * (wave < 0 ? 0.06 : 0.35 + 0.35 * wave);
      }
      stormApplied = true;
    }
    function restoreStormBrownout() {
      if (!stormApplied) return;
      for (const e of cityWindows.meshes) {
        const arr = e.mesh.instanceColor && e.mesh.instanceColor.array;
        if (!arr) continue;
        arr.set(e.base);
        e.mesh.instanceColor.needsUpdate = true;
      }
      for (const d of cityDead) d.m.emissiveIntensity = d.base;
      stormApplied = false;
    }

    // One-shot springback to the EXACT decor baseline (window colors +
    // static panel intensities). Flicker/hazard materials recompute from
    // base every frame, so they need no restore.
    function restoreBlizzardBaseline() {
      for (const e of cityWindows.meshes) {
        const arr = e.mesh.instanceColor && e.mesh.instanceColor.array;
        if (!arr) continue;
        arr.set(e.base);
        e.mesh.instanceColor.needsUpdate = true;
      }
      for (const d of cityDead) d.m.emissiveIntensity = d.base;
      blizzardApplied = false;
    }
    // ---- EERIE derelict city life: stalled monorail, abandoned traffic,
    // watching drones. Material colors restore one-shot when the weather
    // (or theme) leaves; motion/counts recompute every frame, so there is
    // no persistent state.
    const DRONE_BASE = droneMats.map((m) => m.color.clone());
    const TRAIN_HEAD_BASE = new THREE.Color("#fef9c3");
    const TRAIN_WIN_BASE = new THREE.Color("#dff6ff");
    const TRAIN_HEAD_DEAD = new THREE.Color("#2a2410");
    const TRAIN_WIN_DIM = new THREE.Color("#39423a");
    const DRONE_WARN = [new THREE.Color("#f43f5e"), new THREE.Color("#f59e0b"), new THREE.Color("#ef4444")];
    const DRONE_DARK = new THREE.Color("#1a0d05");
    let derelictApplied = false;
    const trainState = [{ ph: 0, mode: 0, t: 2 }, { ph: 0.7, mode: 0, t: 5 }];
    const droneState = DRONE_POS.map(() => ({ t: 1 + Math.random() * 5, jt: 0, jx: 0, jz: 0 }));
    function restoreDerelict() {
      trainHeadMat.color.copy(TRAIN_HEAD_BASE);
      trainWinMat.color.copy(TRAIN_WIN_BASE);
      for (let i = 0; i < drones.length; i++) drones[i].material.color.copy(DRONE_BASE[i]);
      derelictApplied = false;
    }
    // ---- EERIE building distortion: subtle crooked leans, slumps and
    // misaligned offsets + rare micro-shudder jolts. Reads the same
    // cityBlocks entries the hurricane rig drives (EERIE/HURRICANE are
    // mutually exclusive weathers, so no write contention); every touched
    // block is rewritten to its exact recorded rest transform on weather
    // change. Amplitudes stay sub-decimeter so the static window decals
    // never visibly detach.
    let distortGen = -1, distortApplied = false;
    const DIST_MAX = 128;
    const distJoltT = new Float32Array(DIST_MAX);
    const distJoltA = new Float32Array(DIST_MAX);
    function updateEerieDistort(dt, ts) {
      const list = cityBlocks.list;
      if (cityBlocks.gen !== distortGen) {
        distortGen = cityBlocks.gen;
        distortApplied = false;
        for (let i = 0; i < DIST_MAX; i++) { distJoltT[i] = 1 + Math.random() * 9; distJoltA[i] = 0; }
      }
      const n = Math.min(list.length, DIST_MAX);
      let blockDirty = false, ring2Dirty = false;
      for (let i = 0; i < n; i++) {
        const e = list[i];
        const h1 = winHash(i * 31 + 7), h2 = winHash(i * 57 + 13), h3 = winHash(i * 91 + 29);
        // Micro-shudder jolts: rare, fast-decaying structural groans.
        distJoltT[i] -= dt;
        if (distJoltT[i] <= 0) { distJoltT[i] = 3 + Math.random() * 14; distJoltA[i] = 1; }
        distJoltA[i] *= Math.exp(-dt * 9);
        const jt = Math.sin(ts * 0.12 + i * 2.7) * 0.035 * distJoltA[i];
        const leanX = (h1 - 0.5) * 0.07;
        const leanZ = (h2 - 0.5) * 0.07;
        const sink = h3 < 0.4 ? h3 * 0.35 : 0;
        const offX = (h2 - 0.5) * 0.2 + jt;
        const offZ = (h1 - 0.5) * 0.2;
        if (e.kind === 2) {
          for (let pi = 0; pi < e.parts.length; pi++) {
            const m = e.parts[pi], bs = e.base[pi];
            m.position.set(bs[0] + offX, bs[1] - sink, bs[2] + offZ);
          }
        } else {
          const mesh = e.kind === 0 ? cityBlocks.meshBlock : cityBlocks.meshRing2;
          dummy.position.set(e.bx + offX, e.by - sink, e.bz + offZ);
          dummy.rotation.set(leanX + jt * 0.3, (h3 - 0.5) * 0.06, leanZ);
          dummy.scale.set(e.sx, e.sy, e.sz);
          dummy.updateMatrix();
          mesh.setMatrixAt(e.idx, dummy.matrix);
          if (e.kind === 0) blockDirty = true; else ring2Dirty = true;
        }
      }
      if (blockDirty && cityBlocks.meshBlock) cityBlocks.meshBlock.instanceMatrix.needsUpdate = true;
      if (ring2Dirty && cityBlocks.meshRing2) cityBlocks.meshRing2.instanceMatrix.needsUpdate = true;
      distortApplied = true;
    }
    function restoreEerieDistort() {
      const list = cityBlocks.list;
      const n = Math.min(list.length, DIST_MAX);
      let blockDirty = false, ring2Dirty = false;
      for (let i = 0; i < n; i++) {
        const e = list[i];
        if (e.kind === 2) {
          for (let pi = 0; pi < e.parts.length; pi++) {
            const m = e.parts[pi], bs = e.base[pi];
            m.position.set(bs[0], bs[1], bs[2]);
          }
        } else {
          const mesh = e.kind === 0 ? cityBlocks.meshBlock : cityBlocks.meshRing2;
          dummy.position.set(e.bx, e.by, e.bz);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(e.sx, e.sy, e.sz);
          dummy.updateMatrix();
          mesh.setMatrixAt(e.idx, dummy.matrix);
          if (e.kind === 0) blockDirty = true; else ring2Dirty = true;
        }
      }
      if (blockDirty && cityBlocks.meshBlock) cityBlocks.meshBlock.instanceMatrix.needsUpdate = true;
      if (ring2Dirty && cityBlocks.meshRing2) cityBlocks.meshRing2.instanceMatrix.needsUpdate = true;
      distortApplied = false;
    }
    // ---- Town snow accumulation (SNOW dusting → SNOWSTORM blanket) ----
    // citySnow.caps holds the rooftop/street base transforms built by
    // decor/cyber.js; cover eases toward WEATHER_REGISTRY.snowCover and the
    // mesh renders at count 0 when it hits 0, so clearing the weather leaves
    // no trace. Rebuilds mid-snow snap (no pop) via the gen counter.
    let snowGen = -1;
    let lastCapWeather = "";
    const SNOW_DUST = new THREE.Color("#cdd9e8");
    const SNOW_BLANKET = new THREE.Color("#f4f8fd");
    function writeSnowCaps(w) {
      const mesh = citySnow.mesh;
      if (!mesh) return;
      const cover = citySnow.cover;
      const thick = 0.03 + cover * 0.13;
      const caps = citySnow.caps;
      for (let i = 0; i < caps.length; i++) {
        const c = caps[i];
        dummy.position.set(c.x, c.y + thick / 2 - 0.015, c.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(c.sx + 0.07, thick, c.sz + 0.07);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      const m = citySnow.mat;
      m.opacity = Math.min(1, cover * 1.25);
      if (w && w.capColor) {
        m.color.set(w.capColor);
        m.emissive.set(w.capEmissive || w.capColor);
        m.emissiveIntensity = (w.capEmissiveI || 0.12) * Math.min(1, cover * 1.25);
      } else {
        m.color.lerpColors(SNOW_DUST, SNOW_BLANKET, cover);
        m.emissive.set("#dce9f7");
        m.emissiveIntensity = 0.04 + cover * 0.22;
      }
    }
    function updateTownSnow(dt) {
      const wid = game.env.weather;
      const w = WEATHER_REGISTRY[wid] || WEATHER_REGISTRY.CLEAR;
      // Tuner override (worm#60): snowCover slider rides on top of the
      // registry baseline; null = follow the weather entry exactly.
      const target = tune && tune.snowCover != null ? tune.snowCover : (w.snowCover || 0);
      const weatherChanged = wid !== lastCapWeather;
      if (weatherChanged) lastCapWeather = wid;
      if (citySnow.gen !== snowGen) {
        snowGen = citySnow.gen;
        citySnow.cover = target;   // rebuild during snow: snap, no pop
        if (citySnow.mesh) writeSnowCaps(w);
      }
      const mesh = citySnow.mesh;
      if (!mesh) return;
      if (Math.abs(citySnow.cover - target) > 0.002 || (weatherChanged && target > 0)) {
        citySnow.cover += (target - citySnow.cover) * (1 - Math.exp(-dt * 1.8));
        writeSnowCaps(w);
      }
      const show = citySnow.cover > 0.02;
      mesh.count = show ? citySnow.caps.length : 0;
      // Grid icicles along building/grid ledges during SNOW/SNOWSTORM.
      if (citySnow.cover > 0.15 && citySnow.caps.length > 0) {
        const caps = citySnow.caps;
        const nIc = Math.min(ICICLE_MAX, caps.length * 2);
        const icScale = Math.min(1.35, (citySnow.cover - 0.15) / 0.85 * 1.25);
        for (let i = 0; i < nIc; i++) {
          const c = caps[i % caps.length];
          const side = (i & 1) ? 1 : -1;
          const off = (((i * 37) % 10) / 10 - 0.5) * c.sx * 0.8;
          dummy.position.set(c.x + off, c.y - 0.16 * icScale, c.z + side * c.sz * 0.48);
          dummy.rotation.set(Math.PI, i * 0.7, 0);
          dummy.scale.set(0.85 + (i % 3) * 0.2, icScale * (0.7 + (i % 4) * 0.2), 0.85 + (i % 3) * 0.2);
          dummy.updateMatrix();
          icicleMesh.setMatrixAt(i, dummy.matrix);
        }
        icicleMesh.count = nIc;
        icicleMesh.instanceMatrix.needsUpdate = true;
      } else {
        icicleMesh.count = 0;
      }
      // Exact-baseline springback: once fully melted, reset the material to
      // its build-time values so nothing leaks into the next snowfall.
      if (!show && target === 0 && citySnow.cover > 0) {
        citySnow.cover = 0;
        const m = citySnow.mat;
        m.opacity = 0;
        m.emissiveIntensity = 0;
        m.color.set("#e9f1fa");
        m.emissive.set("#dce9f7");
      }
    }
    function updateEerieCity(dt, ts) {
      // Decor rebuild (theme switch) hands us fresh baseline meshes; nothing
      // to restore and stale refs must be dropped.
      if (cityWindows.gen !== eerieGen) { eerieGen = cityWindows.gen; eerieApplied = false; }
      let dropped = 0, dead = 0;
      // District brownout: rare whole-grid sag paired with the vignette
      // dread pulse + crimson strobe. Irregular — never rhythmic.
      if (ts > brownAt) { brownUntil = ts + 600 + Math.random() * 1500; brownAt = ts + 8000 + Math.random() * 15000; }
      const brown = ts < brownUntil ? 0.4 : 1;
      // Sickly color temperature: pull cyan/pink/indigo toward gangrenous
      // green-yellow so the whole skyline reads wrong.
      const SR = 0.78, SG = 1.0, SB = 0.82;
      for (const e of cityWindows.meshes) {
        const ic = e.mesh.instanceColor;
        if (!ic) continue;
        const arr = ic.array, base = e.base, n = e.count;
        if (!e.grid || e.grid.n !== n) {
          // Seed distribution: mostly dead from the first frame (no pop-in).
          const mode = new Uint8Array(n), t = new Float32Array(n);
          for (let i = 0; i < n; i++) {
            const h = winHash(i * 3 + 11);
            mode[i] = h < 0.68 ? GRID_DEAD : h < 0.86 ? GRID_WEAK : h < 0.96 ? GRID_SPUTTER : GRID_SURGE;
            t[i] = 0.05 + h * 5;
          }
          e.grid = { n, mode, t };
        }
        const { mode, t } = e.grid;
        for (let i = 0; i < n; i++) {
          t[i] -= dt;
          if (t[i] <= 0) {
            const r = Math.random(), m0 = mode[i];
            if (m0 === GRID_DEAD) {
              if (r < 0.12) { mode[i] = GRID_SPUTTER; t[i] = 0.09 + Math.random() * 0.3; }
              else if (r < 0.18) { mode[i] = GRID_SURGE; t[i] = 0.06 + Math.random() * 0.12; }
              else if (r < 0.4) { mode[i] = GRID_WEAK; t[i] = 1.4 + Math.random() * 3.6; }
              else t[i] = 1.3 + Math.random() * 5.0;
            } else if (m0 === GRID_SPUTTER) {
              mode[i] = Math.random() < 0.42 ? GRID_WEAK : GRID_DEAD;
              t[i] = mode[i] === GRID_WEAK ? 0.7 + Math.random() * 2.6 : 1.1 + Math.random() * 4.2;
            } else if (m0 === GRID_SURGE) {
              mode[i] = GRID_DEAD; t[i] = 2.4 + Math.random() * 7.0;
            } else {
              if (r < 0.16) { mode[i] = GRID_SPUTTER; t[i] = 0.08 + Math.random() * 0.26; }
              else if (r < 0.21) { mode[i] = GRID_SURGE; t[i] = 0.06 + Math.random() * 0.1; }
              else if (r < 0.55) t[i] = 1.0 + Math.random() * 3.2;
              else { mode[i] = GRID_DEAD; t[i] = 1.4 + Math.random() * 4.6; }
            }
          }
          const m = mode[i];
          const g = gridGain(m, ts, winHash(i * 7 + 5)) * brown;
          if (m === GRID_DEAD) dead++; else if (g > 0.5) dropped++;
          const j = i * 3;
          arr[j] = base[j] * g * SR;
          arr[j + 1] = base[j + 1] * g * SG;
          arr[j + 2] = base[j + 2] * g * SB;
        }
        ic.needsUpdate = true;
      }
      eerieApplied = true;
      // Neon signs / holo panels: the normal loop rewrites intensities from
      // base every frame — the grid state machine rides on top and vanishes
      // when the weather changes (no persistent state).
      for (const f of cityFlicker) {
        if (!f.grid) gridSeed(f.grid = { mode: 0, t: 0 });
        const m = gridStep(f.grid, dt);
        const g = gridGain(m, ts, f.ph * 13);
        f.m.emissiveIntensity *= m === GRID_DEAD ? 0.03 : g;
        if (m === GRID_DEAD) dead++; else if (g > 0.5) dropped++;
      }
      // Hazard strobes: long dead stretches with rare sputter bursts.
      for (const h of cityHazards) {
        if (!h.grid) gridSeed(h.grid = { mode: 0, t: 0 });
        const m = gridStep(h.grid, dt);
        const g = gridGain(m, ts, h.ph * 7);
        h.m.emissiveIntensity *= m === GRID_DEAD ? 0.05 : g;
        if (m === GRID_DEAD) dead++; else if (g > 0.5) dropped++;
      }
      // Static sign/band/glyph panels (no per-frame writer): killed by the
      // same state machine, restored one-shot in restoreCityWindows().
      for (const d of cityDead) {
        if (!d.grid) gridSeed(d.grid = { mode: 0, t: 0 });
        const m = gridStep(d.grid, dt);
        const g = gridGain(m, ts, d.ph * 11);
        d.m.emissiveIntensity = d.base * (m === GRID_DEAD ? 0.03 : g);
        if (m === GRID_DEAD) dead++; else if (g > 0.5) dropped++;
      }
      // Short-circuit spark bursts popping off dying rooftops.
      sparkAt -= dt;
      if (sparkAt <= 0 && cityBlocks.list.length) {
        sparkAt = 0.5 + Math.random() * 1.8;
        const e = cityBlocks.list[(Math.random() * cityBlocks.list.length) | 0];
        const nn = 3 + ((Math.random() * 4) | 0);
        for (let k = 0; k < nn; k++) {
          let s = null;
          for (let pi = 0; pi < SPARK_N; pi++) { const p = sparkState[pi]; if (!p.alive) { s = p; break; } }
          if (!s) break;
          s.alive = true;
          s.x = e.x + (Math.random() - 0.5) * e.w * 0.6;
          s.y = -0.5 + e.h + 0.15 + Math.random() * 0.25;
          s.z = e.z + (Math.random() - 0.5) * e.w * 0.6;
          s.vx = (Math.random() - 0.5) * 1.7;
          s.vy = 0.7 + Math.random() * 1.7;
          s.vz = (Math.random() - 0.5) * 1.7;
          s.max = s.life = 0.18 + Math.random() * 0.3;
        }
      }
      let sc = 0;
      for (let i = 0; i < SPARK_N; i++) {
        const s = sparkState[i];
        if (!s.alive) continue;
        s.vy -= 6.5 * dt;
        s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
        s.life -= dt;
        if (s.life <= 0 || s.y < -0.4) { s.alive = false; continue; }
        const k = s.life / s.max;
        const ss = 0.03 + 0.05 * k;
        dummy.position.set(s.x, s.y, s.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(ss, ss, ss);
        dummy.updateMatrix();
        sparks.setMatrixAt(sc++, dummy.matrix);
      }
      sparks.count = sc;
      sparks.instanceMatrix.needsUpdate = true;
      eerieDropped = dropped;
      eerieDead = dead;
    }

    function updateCityLife(dt, ts, twisters) {
      // Sandbox (worm#61): the fixed-origin city life NEVER mounts — the
      // district streams per chunk inside the sand window (towers, decks,
      // steam plumes). Trains/cars/drones/peds pinned to origin coordinates
      // would float over the void as the terrain streams away, so sandbox
      // hides all of it regardless of roam distance.
      const nearOrigin = !game.sandbox;
      const on = game.env.theme === "CYBER" && nearOrigin;
      const wEnv = WEATHER_REGISTRY[game.env.weather];
      const eerie = on && !!(wEnv && wEnv.brokenCity);
      const isHurr = on && game.env.weather === "HURRICANE";
      const isStorm = on && (game.env.weather === "STORM" || isHurr);
      // Blizzard grid clock (worm#219). Runs whenever the theme is CYBER
      // (both modes) so severity stays continuous across sandbox↔arena
      // toggles; writes only land in the arena pass below. EERIE owns the
      // grid outright — entering it kills any blizzard storm state.
      const cyberTheme = game.env.theme === "CYBER";
      const blizzard = cyberTheme && !!(wEnv && wEnv.gridBlackout);
      blizzardPending = false;
      if (!cyberTheme) {
        if (blizzardApplied) restoreBlizzardBaseline();
        if (bgrid.active()) bgrid.reset();
        lastBlizzard = false;
      } else if (eerie) {
        if (blizzardApplied) restoreBlizzardBaseline();
        if (bgrid.active()) bgrid.reset();
        lastBlizzard = false;
      } else if (blizzard) {
        if (!lastBlizzard) { lastBlizzard = true; bgrid.stormStart(); }
        bgrid.step(dt);
        blizzardPending = on;   // writes only where the decor is mounted
      } else {
        if (lastBlizzard) { lastBlizzard = false; bgrid.stormEnd(); }
        if (bgrid.active()) {   // recovery keeps running after the front clears
          bgrid.step(dt);
          blizzardPending = on;
        }
      }
      trainA.visible = trainB.visible = on;
      trailA.visible = trailB.visible = on && !eerie;  // dead trains leave no light trails
      cars.count = on ? (eerie ? 2 : CAR_N) : 0;      // abandoned hovercars
      canopies.count = cars.count;
      thrusters.count = eerie ? 0 : cars.count;        // dead engines
      fins.count = cars.count;
      gcars.count = on && !eerie ? GCAR_N : 0;         // streets emptied
      pedBodies.count = on ? PED_TOTAL : 0;
      pedHeads.count = on ? PED_TOTAL : 0;
      for (const d of drones) d.visible = on;
      if (!on) {
        if (derelictApplied) restoreDerelict();
        if (stormApplied) restoreStormBrownout();
        icicleMesh.count = 0;
        gcarSnowMesh.count = 0;
        carSnowMesh.count = 0;
        hurrPoleMesh.count = 0;
        hurrPoleTipMesh.count = 0;
        return;
      }

      // Trains ping-pong along their chords so the wrap never pops on screen.
      // EERIE: stalled on the tracks — frozen between rare lurching bursts,
      // position quantized into mechanical steps, headlights sputtering and
      // interior bands half-dead.
      const a = CITY.trackA, b = CITY.trackB;
      if (eerie) {
        for (let ti = 0; ti < 2; ti++) {
          const st = trainState[ti];
          st.t -= dt;
          if (st.t <= 0) {
            st.mode = st.mode === 0 ? 1 : 0;
            st.t = st.mode === 1 ? 0.45 + Math.random() * 0.5 : 3.5 + Math.random() * 7;
          }
          if (st.mode === 1) st.ph = (st.ph + dt * 0.55) % 2;
        }
        const kA = trainState[0].ph, triA = kA < 1 ? kA : 2 - kA;
        const qA = Math.floor(triA * 24) / 24;   // mechanical step quantization
        trainA.position.set(a.x0 + qA * (a.x1 - a.x0), a.y, a.z);
        const kB = trainState[1].ph, triB = kB < 1 ? kB : 2 - kB;
        const qB = Math.floor(triB * 24) / 24;
        trainB.position.set(b.x, b.y, b.z0 + qB * (b.z1 - b.z0));
        // Dying headlights: stepped sputter between lit and burnt-out.
        trainHeadMat.color.copy((((ts * 0.023) | 0) % 4) === 0 ? TRAIN_HEAD_DEAD : TRAIN_HEAD_BASE);
        // Half-dead interior window bands.
        trainWinMat.color.copy((((ts * 0.011) | 0) % 5) === 0 ? TRAIN_HEAD_DEAD : TRAIN_WIN_DIM);
        derelictApplied = true;
      } else {
        const kA = (ts * 0.00011) % 2, triA = kA < 1 ? kA : 2 - kA;
        trainA.position.set(a.x0 + triA * (a.x1 - a.x0), a.y, a.z);
        trailA.position.set(trainA.position.x - 4.4 * (kA < 1 ? 1 : -1), a.y, a.z);
        const kB = (ts * 0.00009 + 0.7) % 2, triB = kB < 1 ? kB : 2 - kB;
        trainB.position.set(b.x, b.y, b.z0 + triB * (b.z1 - b.z0));
        trailB.position.set(b.x, b.y, trainB.position.z - 4.4 * (kB < 1 ? 1 : -1));
      }

      // Sky traffic: constant-speed lanes, wrapped at the span ends.
      // HURRICANE: sky cars are picked up and hurled around tornado funnels!
      const tSec = ts * 0.001;
      const hasTw = isHurr && Array.isArray(twisters) && twisters.length > 0;
      if (!eerie) for (let i = 0; i < CAR_N; i++) {
        const st = carState[i], ln = CAR_LANES[st.lane];
        if (isHurr) {
          const tw = hasTw ? twisters[i % twisters.length] : { x: (i % 2 ? -6 : 6), z: (i % 3 ? -5 : 5) };
          const ang = tSec * (2.6 + (i % 4) * 0.35) + i * 1.7;
          const rad = 1.8 + (i % 5) * 0.75;
          const cy = 2.0 + ((tSec * 1.4 + i * 0.8) % 8.5);
          const px = tw.x + Math.cos(ang) * rad;
          const pz = tw.z + Math.sin(ang) * rad;
          dummy.position.set(px, cy, pz);
          dummy.rotation.set(tSec * 3.1 + i, tSec * 4.0 + i, tSec * 2.5);
          dummy.scale.set(0.55, 0.15, 0.15);
          dummy.updateMatrix();
          cars.setMatrixAt(i, dummy.matrix);
          canopies.setMatrixAt(i, dummy.matrix);
          thrusters.setMatrixAt(i, dummy.matrix);
          fins.setMatrixAt(i, dummy.matrix);
        } else {
          st.s += ln.speed * ln.dir * dt;
          if (st.s > ln.span) st.s = -ln.span;
          if (st.s < -ln.span) st.s = ln.span;
          const cy = ln.y + Math.sin(ts * 0.002 + i * 1.3) * 0.08;
          const isX = ln.axis === "x";
          dummy.rotation.set(0, 0, 0);
          dummy.position.set(isX ? st.s : ln.off, cy, isX ? ln.off : st.s);
          dummy.scale.set(isX ? 0.55 : 0.15, 0.15, isX ? 0.15 : 0.55);
          dummy.updateMatrix();
          cars.setMatrixAt(i, dummy.matrix);
          if (citySnow.cover > 0.08) {
            const sc = Math.min(1, citySnow.cover);
            dummy.position.set(isX ? st.s : ln.off, cy + 0.08 * sc, isX ? ln.off : st.s);
            dummy.scale.set((isX ? 0.66 : 0.24) * (0.6 + 0.4 * sc), 0.16 * sc, (isX ? 0.24 : 0.66) * (0.6 + 0.4 * sc));
            dummy.updateMatrix();
            carSnowMesh.setMatrixAt(i, dummy.matrix);
          }
          const put = (off, dy, sx, sy, sz, mesh) => {
            dummy.position.set(isX ? st.s + off * ln.dir : ln.off, cy + dy, isX ? ln.off : st.s + off * ln.dir);
            dummy.scale.set(sx, sy, sz);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);
          };
          put(0.09, 0.105, isX ? 0.2 : 0.13, 0.08, isX ? 0.13 : 0.2, canopies);
          put(-0.31, -0.01, isX ? 0.09 : 0.13, 0.07, isX ? 0.13 : 0.09, thrusters);
          put(-0.2, 0.1, isX ? 0.05 : 0.11, 0.12, isX ? 0.11 : 0.05, fins);
        }
      }
      carSnowMesh.count = (!eerie && !isHurr && citySnow.cover > 0.08) ? CAR_N : 0;
      if (carSnowMesh.count) carSnowMesh.instanceMatrix.needsUpdate = true;
      cars.instanceMatrix.needsUpdate = true;
      canopies.instanceMatrix.needsUpdate = true;
      thrusters.instanceMatrix.needsUpdate = true;
      fins.instanceMatrix.needsUpdate = true;

      // Ground traffic wraps at its lane bounds.
      // SNOWSTORM: cars stall in deep snow and get completely buried in snowdrifts.
      // HURRICANE: ground cars are ripped off the roads and spun inside funnels.
      const snowDrag = citySnow.cover > 0.08 ? Math.max(0.10, 1 - citySnow.cover * 0.90) : 1;
      if (!eerie) for (let i = 0; i < GCAR_N; i++) {
        const st = gcarState[i], ln = GCAR_LANES[st.lane];
        if (isHurr) {
          const tw = hasTw ? twisters[i % twisters.length] : { x: (i % 2 ? -5 : 5), z: (i % 3 ? 4 : -4) };
          const ang = tSec * (2.9 + (i % 3) * 0.45) + i * 1.3;
          const rad = 1.4 + (i % 4) * 0.7;
          const gy = 0.8 + ((tSec * 1.7 + i * 0.9) % 7.5);
          dummy.position.set(tw.x + Math.cos(ang) * rad, gy, tw.z + Math.sin(ang) * rad);
          dummy.rotation.set(tSec * 3.6 + i, tSec * 4.3 + i, tSec * 2.9);
          dummy.scale.set(0.62, 0.2, 0.3);
          dummy.updateMatrix();
          gcars.setMatrixAt(i, dummy.matrix);
        } else {
          st.s += ln.speed * ln.dir * dt * snowDrag;
          if (st.s > ln.hi) st.s = ln.lo;
          if (st.s < ln.lo) st.s = ln.hi;
          dummy.rotation.set(0, 0, 0);
          if (ln.axis === "x") {
            dummy.position.set(st.s, ln.y, ln.off);
            dummy.scale.set(0.62, 0.2, 0.3);
          } else {
            dummy.position.set(ln.off, ln.y, st.s);
            dummy.scale.set(0.3, 0.2, 0.62);
          }
          dummy.updateMatrix();
          gcars.setMatrixAt(i, dummy.matrix);
          if (citySnow.cover > 0.08) {
            const sc = Math.min(1, citySnow.cover);
            const sx = (ln.axis === "x" ? 0.62 : 0.30) + 0.16 * sc;
            const sz = (ln.axis === "x" ? 0.30 : 0.62) + 0.16 * sc;
            const sy = 0.12 + 0.20 * sc;
            dummy.position.set(ln.axis === "x" ? st.s : ln.off, ln.y + 0.06 * sc, ln.axis === "x" ? ln.off : st.s);
            dummy.scale.set(sx, sy, sz);
            dummy.updateMatrix();
            gcarSnowMesh.setMatrixAt(i, dummy.matrix);
          }
        }
      }
      gcarSnowMesh.count = (!eerie && !isHurr && citySnow.cover > 0.08) ? GCAR_N : 0;
      if (gcarSnowMesh.count) gcarSnowMesh.instanceMatrix.needsUpdate = true;
      gcars.instanceMatrix.needsUpdate = true;

      // Hurricane ripped-out flying grid poles with sparking insulator tips.
      if (isHurr && !eerie) {
        for (let i = 0; i < POLE_N; i++) {
          const tw = hasTw ? twisters[i % twisters.length] : { x: (i % 2 ? -6 : 6), z: (i % 3 ? -5 : 5) };
          const ang = tSec * (2.4 + (i % 4) * 0.38) + i * 2.1;
          const rad = 1.6 + (i % 5) * 0.85;
          const py = 1.6 + ((tSec * 1.5 + i * 1.1) % 9.5);
          const px = tw.x + Math.cos(ang) * rad;
          const pz = tw.z + Math.sin(ang) * rad;
          const rx = tSec * 2.8 + i, ry = tSec * 3.5 + i, rz = tSec * 2.2;
          dummy.position.set(px, py, pz);
          dummy.rotation.set(rx, ry, rz);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          hurrPoleMesh.setMatrixAt(i, dummy.matrix);
          dummy.position.set(px + Math.sin(rz) * 0.85, py + Math.cos(rx) * 0.85, pz);
          dummy.scale.set(0.14, 0.14, 0.14);
          dummy.updateMatrix();
          hurrPoleTipMesh.setMatrixAt(i, dummy.matrix);
        }
        hurrPoleMesh.count = POLE_N;
        hurrPoleTipMesh.count = POLE_N;
        hurrPoleMesh.instanceMatrix.needsUpdate = true;
        hurrPoleTipMesh.instanceMatrix.needsUpdate = true;
      } else {
        hurrPoleMesh.count = 0;
        hurrPoleTipMesh.count = 0;
      }

      // Hover drones: gentle bob + occasional blink-off. EERIE: hanging
      // motionless like they're watching the arena, then twitching/spasming
      // with red-amber warning lights.
      for (let i = 0; i < drones.length; i++) {
        const d = drones[i], ph = i * 2.1;
        if (eerie) {
          const st = droneState[i];
          st.t -= dt;
          if (st.t <= 0) {
            st.t = 1.6 + Math.random() * 6;
            st.jt = 0.09;
            st.jx = (Math.random() - 0.5) * 0.55;
            st.jz = (Math.random() - 0.5) * 0.55;
          }
          st.jt -= dt;
          const j = st.jt > 0 ? 1 : 0;
          d.position.set(DRONE_POS[i][0] + st.jx * j, DRONE_POS[i][1], DRONE_POS[i][2] + st.jz * j);
          const ws = ((ts * 0.019 + i * 37) | 0) % 5;
          d.material.color.copy(ws === 0 ? DRONE_DARK : DRONE_WARN[i]);
          derelictApplied = true;
        } else {
          d.position.set(DRONE_POS[i][0], DRONE_POS[i][1] + Math.sin(ts * 0.0016 + ph) * 0.22, DRONE_POS[i][2]);
          d.visible = Math.sin(ts * 0.004 + ph * 3.7) > -0.62;
        }
      }

      // Beacon pulse + billboard flicker with rare cut-outs. EERIE: the
      // rooftop beacon dies to an ember.
      if (cityState.beaconMat) cityState.beaconMat.emissiveIntensity = eerie ? 0.06 : 1.5 + 1.4 * Math.pow(Math.max(0, Math.sin(ts * 0.0028)), 3);
      for (const f of cityFlicker) {
        let v = f.base * (0.82 + 0.18 * Math.sin(ts * f.sp + f.ph));
        if (Math.sin(ts * 0.0009 + f.ph * 5.1) > 0.985) v *= 0.25;
        f.m.emissiveIntensity = v;
      }

      // Hazard strobes: double-flash amber, with the occasional dead
      // stretch when the district's power sags.
      for (const h of cityHazards) {
        const k = ((ts * h.sp + h.ph) % 1 + 1) % 1;
        let v = h.base * ((k < 0.1 || (k > 0.18 && k < 0.28)) ? 1 : 0.07);
        if (Math.sin(ts * 0.0006 + h.ph * 9.1) > 0.992) v *= 0.15;
        h.m.emissiveIntensity = v;
      }

      // EERIE broken-city pass. Runs AFTER the flicker/hazard loops so the
      // neon death/surge modifiers multiply the just-written intensities;
      // those reset every frame, and window colors restore in one shot when
      // the weather changes away — no persistent visual state either way.
      if (eerie) {
        updateEerieCity(dt, ts);
        updateEerieDistort(dt, ts);
      } else {
        if (eerieApplied) restoreCityWindows();
        if (distortApplied) restoreEerieDistort();
        if (derelictApplied) restoreDerelict();
      }

      // Blizzard grid writes (worm#219): applied AFTER the flicker/hazard
      // loops so the grid multiplies the just-written intensities. When
      // the recovery ramp finishes (clock idle, nothing pending), the
      // baseline springs back in one shot — provably exact.
      if (blizzardPending) {
        if (stormApplied) restoreStormBrownout();
        applyBlizzardGrid(ts);
        blizzardApplied = true;
      } else {
        if (blizzardApplied) restoreBlizzardBaseline();
        if (isStorm && !eerie) {
          applyStormBrownout(ts);
        } else if (stormApplied) {
          restoreStormBrownout();
        }
      }

      // Town snow accumulation rides the same CYBER gate + springback rules.
      updateTownSnow(dt);

      // Pedestrians: patrol, duck through doors, reappear at the far end.
      for (let i = 0; i < PED_N; i++) {
        const st = pedState[i], seg = st.seg;
        let sc = 1;
        if (st.state === 0) {
          st.s += st.speed * st.dir * dt * (eerie ? 0.12 : 1);  // EERIE: uncanny shambling
          if (st.s > seg.hi) { st.s = seg.hi; st.dir = -1; }
          if (st.s < seg.lo) { st.s = seg.lo; st.dir = 1; }
          st.cool -= dt;
          if (st.door != null && st.cool <= 0 &&
              ((st.dir > 0 && st.s >= st.door) || (st.dir < 0 && st.s <= st.door))) {
            st.state = 1; st.t = 0;
          }
        } else if (st.state === 1) {          // stepping inside
          st.t += dt / 0.4;
          sc = Math.max(0, 1 - st.t);
          if (st.t >= 1) {
            st.state = 2; st.t = 0;
            st.s = st.dir > 0 ? seg.lo : seg.hi;
            st.dir *= -1;
          }
        } else if (st.state === 2) {          // inside, off-screen
          st.t += dt;
          sc = 0;
          if (st.t >= st.pause) { st.state = 3; st.t = 0; }
        } else {                               // coming back out
          st.t += dt / 0.4;
          sc = Math.min(1, st.t);
          if (st.t >= 1) { st.state = 0; st.cool = 2.5; }
        }
        const bob = st.state === 0 ? Math.abs(Math.sin(st.s * 5 + st.phase)) * (eerie ? 0.015 : 0.045) : 0;
        const y = -0.5 + 0.13 * sc + bob;
        if (seg.axis === "z") dummy.position.set(seg.off, y, st.s);
        else dummy.position.set(st.s, y, seg.off);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.13 * sc, 0.26 * sc, 0.13 * sc);
        dummy.updateMatrix();
        pedBodies.setMatrixAt(i, dummy.matrix);
        dummy.position.y += 0.178 * sc;
        dummy.scale.setScalar(0.095 * sc);
        dummy.updateMatrix();
        pedHeads.setMatrixAt(i, dummy.matrix);
      }
      // Rooftop patrols: simple back-and-forth across the roof with a walk
      // bob — no doors up here, they just work their hobbies.
      for (let i = 0; i < RPED_N; i++) {
        const st = rpedState[i], seg = st.spot;
        st.s += st.speed * st.dir * dt * (eerie ? 0.1 : 1);
        if (st.s > seg.hi) { st.s = seg.hi; st.dir = -1; }
        if (st.s < seg.lo) { st.s = seg.lo; st.dir = 1; }
        const bob = Math.abs(Math.sin(st.s * 6 + st.phase)) * 0.04;
        if (seg.axis === "x") dummy.position.set(st.s, seg.y + 0.13 + bob, seg.off);
        else dummy.position.set(seg.off, seg.y + 0.13 + bob, st.s);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0.13, 0.26, 0.13);
        dummy.updateMatrix();
        pedBodies.setMatrixAt(PED_N + i, dummy.matrix);
        dummy.position.y += 0.178;
        dummy.scale.setScalar(0.095);
        dummy.updateMatrix();
        pedHeads.setMatrixAt(PED_N + i, dummy.matrix);
      }
      pedBodies.instanceMatrix.needsUpdate = true;
      pedHeads.instanceMatrix.needsUpdate = true;
    }

  // Debug snapshot for headless probes (allocation fine outside hot path):
  // how many windows are dropping/surging and how many signs are dead right
  // now — proves the broken-city treatment is actually running under EERIE.
  function debug() {
    let windows = 0;
    for (const e of cityWindows.meshes) windows += e.count;
    return {
      eerie: !!(WEATHER_REGISTRY[game.env.weather] || {}).brokenCity && game.env.theme === "CYBER",
      applied: eerieApplied,
      windows,
      dropped: eerieDropped,
      deadSigns: eerieDead,
      snowCover: +citySnow.cover.toFixed(3),
      snowCaps: citySnow.mesh ? citySnow.mesh.count : 0,
      gen: cityWindows.gen,
      distort: distortApplied,
      derelict: derelictApplied,
      // Blizzard grid (worm#219): storm lifecycle + live dropout share.
      blizzard: {
        gate: !!(WEATHER_REGISTRY[game.env.weather] || {}).gridBlackout && game.env.theme === "CYBER",
        active: bgrid.active(),
        applied: blizzardApplied,
        severity: +bgrid.severity().toFixed(3),
        offFraction: +bgrid.offFraction().toFixed(3),
        circuits: bgridLayout ? bgridLayout.total : 0,
        snap: bgrid.snapshot(),
      },
    };
  }

  function lightDim() {
    if (game.env.theme !== "CYBER") return 1;
    if (bgrid.active()) return 1 - 0.54 * bgrid.severity();
    if (game.env.weather === "HURRICANE" || game.env.weather === "STORM") return 0.78;
    return 1;
  }

  return {
    update: updateCityLife,
    debug,
    lightDim,
    trains: [trainA, trainB],   // monorail cars (issue #62 transit-cue proximity)
    mats: [trainMatCY, trainMatPK, trailMatCY, trailMatPK, trainBodyMat, trainWinMat,
      trainRoofMat, trainDarkMat, trainHeadMat, carMat, canopyMat, thrusterMat,
      gcarMat, carSnowMat, icicleMat, poleMat, poleTipMat, pedMat, pedHeadMat, sparkMat, ...droneMats],
  };
}
