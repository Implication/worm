// CYBER city life: monorail trains, sky + ground traffic, hover drones,
// beacon pulse and billboard flicker. Layout from decor/cyber.js.
import { CITY, cityFlicker, cityHazards, cityState } from '../decor/cyber.js';

export function createCityLife(THREE, ctx) {
  const { box, dummy, scene, game, tmpColor } = ctx;
    // ---- CYBER city life: monorail trains, sky traffic, hover drones -----
    // Persistent rigs gated to the CYBER theme (count/visible = 0 elsewhere),
    // same pattern as the fireworks rig. Layout lives in CITY above.
    const trainMatCY = new THREE.MeshBasicMaterial({ color: "#22d3ee", fog: false });
    const trainMatPK = new THREE.MeshBasicMaterial({ color: "#ec4899", fog: false });
    const trailMatCY = new THREE.MeshBasicMaterial({ color: "#22d3ee", fog: false, transparent: true, opacity: 0.3 });
    const trailMatPK = new THREE.MeshBasicMaterial({ color: "#ec4899", fog: false, transparent: true, opacity: 0.3 });
    const trainA = new THREE.Mesh(box, trainMatCY); trainA.scale.set(3.4, 0.3, 0.3);
    const trailA = new THREE.Mesh(box, trailMatCY); trailA.scale.set(5.2, 0.16, 0.16);
    const trainB = new THREE.Mesh(box, trainMatPK); trainB.scale.set(0.3, 0.3, 3.4);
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
    const pedMat = new THREE.MeshBasicMaterial({ fog: false });
    const pedHeadMat = new THREE.MeshBasicMaterial({ fog: false });
    const pedBodies = new THREE.InstancedMesh(box, pedMat, PED_N);
    const pedHeads = new THREE.InstancedMesh(box, pedHeadMat, PED_N);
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
    for (let i = 0; i < PED_N; i++) {
      pedBodies.setColorAt(i, tmpColor.set(PED_JACKETS[i % PED_JACKETS.length]));
      pedHeads.setColorAt(i, tmpColor.set(PED_HEADS[i % PED_HEADS.length]));
    }


    function updateCityLife(dt, ts) {
      const on = game.env.theme === "CYBER";
      trainA.visible = trailA.visible = trainB.visible = trailB.visible = on;
      cars.count = on ? CAR_N : 0;
      gcars.count = on ? GCAR_N : 0;
      pedBodies.count = on ? PED_N : 0;
      pedHeads.count = on ? PED_N : 0;
      for (const d of drones) d.visible = on;
      if (!on) return;

      // Trains ping-pong along their chords so the wrap never pops on screen.
      const a = CITY.trackA, b = CITY.trackB;
      const kA = (ts * 0.00011) % 2, triA = kA < 1 ? kA : 2 - kA;
      trainA.position.set(a.x0 + triA * (a.x1 - a.x0), a.y, a.z);
      trailA.position.set(trainA.position.x - 4.4 * (kA < 1 ? 1 : -1), a.y, a.z);
      const kB = (ts * 0.00009 + 0.7) % 2, triB = kB < 1 ? kB : 2 - kB;
      trainB.position.set(b.x, b.y, b.z0 + triB * (b.z1 - b.z0));
      trailB.position.set(b.x, b.y, trainB.position.z - 4.4 * (kB < 1 ? 1 : -1));

      // Sky traffic: constant-speed lanes, wrapped at the span ends.
      for (let i = 0; i < CAR_N; i++) {
        const st = carState[i], ln = CAR_LANES[st.lane];
        st.s += ln.speed * ln.dir * dt;
        if (st.s > ln.span) st.s = -ln.span;
        if (st.s < -ln.span) st.s = ln.span;
        dummy.rotation.set(0, 0, 0);
        if (ln.axis === "x") {
          dummy.position.set(st.s, ln.y + Math.sin(ts * 0.002 + i * 1.3) * 0.08, ln.off);
          dummy.scale.set(0.55, 0.15, 0.15);
        } else {
          dummy.position.set(ln.off, ln.y + Math.sin(ts * 0.002 + i * 1.3) * 0.08, st.s);
          dummy.scale.set(0.15, 0.15, 0.55);
        }
        dummy.updateMatrix();
        cars.setMatrixAt(i, dummy.matrix);
      }
      cars.instanceMatrix.needsUpdate = true;

      // Ground traffic wraps at its lane bounds so cars stay on pavement.
      for (let i = 0; i < GCAR_N; i++) {
        const st = gcarState[i], ln = GCAR_LANES[st.lane];
        st.s += ln.speed * ln.dir * dt;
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
      }
      gcars.instanceMatrix.needsUpdate = true;

      // Hover drones: gentle bob + occasional blink-off.
      for (let i = 0; i < drones.length; i++) {
        const d = drones[i], ph = i * 2.1;
        d.position.y = DRONE_POS[i][1] + Math.sin(ts * 0.0016 + ph) * 0.22;
        d.visible = Math.sin(ts * 0.004 + ph * 3.7) > -0.62;
      }

      // Beacon pulse + billboard flicker with rare cut-outs.
      if (cityState.beaconMat) cityState.beaconMat.emissiveIntensity = 1.5 + 1.4 * Math.pow(Math.max(0, Math.sin(ts * 0.0028)), 3);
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

      // Pedestrians: patrol, duck through doors, reappear at the far end.
      for (let i = 0; i < PED_N; i++) {
        const st = pedState[i], seg = st.seg;
        let sc = 1;
        if (st.state === 0) {
          st.s += st.speed * st.dir * dt;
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
        const bob = st.state === 0 ? Math.abs(Math.sin(st.s * 5 + st.phase)) * 0.045 : 0;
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
      pedBodies.instanceMatrix.needsUpdate = true;
      pedHeads.instanceMatrix.needsUpdate = true;
    }

  return {
    update: updateCityLife,
    mats: [trainMatCY, trainMatPK, trailMatCY, trailMatPK, carMat, gcarMat, pedMat, pedHeadMat, ...droneMats],
  };
}
