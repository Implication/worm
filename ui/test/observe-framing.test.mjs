// worm#203 contract tests: per-theme Observe framing bounds + theme isolation.
//
// The issue asks for two things under test:
//  1. "Unit/contract tests verifying Cyber Observe framing bounds" — the
//     CYBER profile (ui/src/observe-framing.js) is bounded, strictly above
//     the shared sightline floor, and actually binds every commanded pose
//     (including a sub-floor user drag, which the planner adopts clamped into
//     its own bounds — the same precedent as its distance cap).
//  2. "confirming Garden and other unrelated themes remain unchanged" — for
//     every unprofiled theme the session opts spread `null`, so the seeded
//     schedule is BYTE-IDENTICAL to the pre-#203 planner (same seed, same
//     inputs, deep-equal shots), and the GARDEN/VOLCANO signature compositions
//     keep their exact authored frame values. DUSK has its own wide profile.
//
// Plus the wiring contracts: the session resolves the profile per watch
// (function opts at enter()), the object form still works, and the CYBER
// signature hint stays ≥ the profile floor (the planner's sanitizeFrame
// would otherwise silently clamp it).
//
// The modules under test are pure and DOM-free: every scenario replays
// exactly (fake clock, fixed candidate bags).
import test from "node:test";
import assert from "node:assert/strict";

import { CYBER_OBSERVE_FRAME, DUSK_OBSERVE_FRAME, observeFrameOpts } from "../src/observe-framing.js";
import { SHOT_DEFAULTS, createShotPlanner } from "../src/shot-planner.js";
import { createObserveSession } from "../src/observe.js";
import { collectSignatureCandidates } from "../src/signature-shots.js";
import { CITY } from "../src/decor/cyber.js";

// The renderer's shared user orbit band (renderer.js CAM_EL_MIN/CAM_EL_MAX) —
// what every theme's session ran with before worm#203.
const BASE = Object.freeze({ elMin: 0.32, elMax: 1.25 });

const T0 = 1000; // fake clock origin (seconds), mirrors signature-shots.test.mjs

// ---- harness ---------------------------------------------------------------

/** Fixed candidate bag: the generic worm/wide pair plus a hinted signature. */
function candidates(withSignature = true) {
  const out = [
    { id: "worm", x: 2, y: 0.4, z: -3 },
    { id: "wide", x: 12, y: 0.4, z: -13 },
  ];
  if (withSignature) {
    out.push({
      id: "sig:cyber:crossing",
      x: CITY.trackB.x + 4,
      y: (CITY.trackA.y + CITY.trackB.y) / 2,
      z: CITY.trackA.z,
      frame: { az: -3 * Math.PI / 4, el: 0.5, dist: 30 },
    });
  }
  return out;
}

/**
 * Seeded planner run at 30 Hz over `seconds`, feeding the previous shot back
 * as the pose (the renderer's feedback loop). Returns every commanded shot.
 */
function runPlanner(opts, seconds = 90, withSignature = true) {
  const planner = createShotPlanner(opts);
  const shots = [];
  const cands = candidates(withSignature);
  let pose = null;
  const dt = 1 / 30;
  for (let t = dt; t <= seconds + 1e-9; t += dt) {
    const shot = planner.plan({
      t,
      aspect: 16 / 9,
      motion: "full",
      pose,
      candidates: cands,
    });
    shots.push(shot);
    pose = {
      azimuth: shot.azimuth,
      elevation: shot.elevation,
      distance: shot.distance,
      target: shot.target,
    };
  }
  return shots;
}

// ---- 1. the profile itself is bounded ---------------------------------------

test("CYBER profile: frozen, finite, strictly above the shared sightline floor", () => {
  assert.ok(Object.isFrozen(CYBER_OBSERVE_FRAME), "profile frozen");
  for (const key of ["elMin", "defaultEl", "wideDist"]) {
    assert.ok(Number.isFinite(CYBER_OBSERVE_FRAME[key]), `${key} finite`);
  }
  // Sightline clearance: strictly above the shared orbit floor (0.32) so
  // Cyber framing can never sink into the street-canyon band, and strictly
  // below the shared ceiling — the user orbit band itself is unchanged.
  assert.ok(CYBER_OBSERVE_FRAME.elMin > BASE.elMin, "elMin above shared floor");
  assert.ok(CYBER_OBSERVE_FRAME.elMin < BASE.elMax, "elMin below shared ceiling");
  // defaultEl stays inside the (profile) elevation band.
  assert.ok(CYBER_OBSERVE_FRAME.defaultEl >= CYBER_OBSERVE_FRAME.elMin);
  assert.ok(CYBER_OBSERVE_FRAME.defaultEl <= BASE.elMax);
  // wideDist stays inside the planner's reachable distance range.
  assert.ok(CYBER_OBSERVE_FRAME.wideDist >= SHOT_DEFAULTS.distMin);
  assert.ok(CYBER_OBSERVE_FRAME.wideDist <= SHOT_DEFAULTS.finalDistMax);
});

// ---- 2. theme gating: CYBER + DUSK profiles ----------------------------------

test("observeFrameOpts: CYBER and DUSK get profiles; unrelated themes keep null", () => {
  assert.equal(observeFrameOpts("CYBER"), CYBER_OBSERVE_FRAME);
  assert.equal(observeFrameOpts("DUSK"), DUSK_OBSERVE_FRAME);
  // The spectator roster, the arch-registry contrast themes, the kept but
  // unprofiled DESERT and anything unknown all spread `null` — the shared framing.
  const others = [
    "GARDEN", "VOLCANO", "DESERT", "ARCADE", "MATRIX",
    "CHRISTMAS", "ARCTIC", "NOT_A_THEME", "",
  ];
  for (const theme of others) {
    assert.equal(observeFrameOpts(theme), null, `${theme} keeps shared framing`);
  }
  assert.equal(observeFrameOpts(undefined), null);
  assert.equal(observeFrameOpts(null), null);
});

// ---- 3. unprofiled themes stay byte-identical --------------------------------

test("unprofiled schedules are byte-identical to the pre-#203 planner", () => {
  const shared = { ...BASE };
  const themes = ["GARDEN", "VOLCANO", "DESERT", "ARCADE", "MATRIX", undefined];
  for (const theme of themes) {
    // Exactly what the renderer builds: shared band + spread(profile|null).
    const themed = { ...BASE, ...observeFrameOpts(theme) };
    const a = runPlanner(shared, 60);
    const b = runPlanner(themed, 60);
    assert.equal(a.length, b.length);
    assert.deepEqual(b, a, `${String(theme)} schedule drifted from shared framing`);
  }
});

// ---- 4. the Cyber floor binds every commanded pose ------------------------------

test("CYBER: no commanded pose dips below the sightline floor (90 s seeded run)", () => {
  const shots = runPlanner({ ...BASE, ...CYBER_OBSERVE_FRAME }, 90);
  assert.ok(shots.length > 1000);
  for (const s of shots) {
    assert.ok(Number.isFinite(s.azimuth) && Number.isFinite(s.elevation) && Number.isFinite(s.distance));
    assert.ok(s.elevation >= CYBER_OBSERVE_FRAME.elMin - 1e-9,
      `elevation ${s.elevation} below floor ${CYBER_OBSERVE_FRAME.elMin} in ${s.shotId}`);
    assert.ok(s.elevation <= BASE.elMax + 1e-9);
    assert.ok(s.distance >= SHOT_DEFAULTS.distMin && s.distance <= SHOT_DEFAULTS.finalDistMax);
  }
  // The profile must actually change the framing: the same seeded run on the
  // shared band commands a different schedule (opening wide 32 vs 38, 41° vs
  // 48°). The floor itself is a hard guarantee against the seeded elevation
  // random-walk over arbitrarily long watches — the injection test below
  // proves the clamp binds deterministically.
  const sharedShots = runPlanner({ ...BASE }, 90);
  assert.notDeepEqual(shots, sharedShots, "profile changed nothing — wiring vacuous");
});

test("CYBER: reduced motion + portrait stay bounded under the profile", () => {
  // Issue scope item 3: motion stays bounded, smooth and reduced-motion
  // compliant. Portrait (9:16) widens the distance and caps at finalDistMax;
  // reduced motion freezes static framing at ≥ the sightline floor.
  const planner = createShotPlanner({ ...BASE, ...CYBER_OBSERVE_FRAME });
  const cands = candidates();
  let pose = null;
  const dt = 1 / 30;
  for (let t = dt; t <= 30; t += dt) {
    const s = planner.plan({ t, aspect: 9 / 16, motion: "reduced", pose, candidates: cands });
    assert.ok(s.elevation >= CYBER_OBSERVE_FRAME.elMin - 1e-9 && s.elevation <= BASE.elMax + 1e-9);
    assert.ok(s.distance >= SHOT_DEFAULTS.distMin && s.distance <= SHOT_DEFAULTS.finalDistMax);
    pose = { azimuth: s.azimuth, elevation: s.elevation, distance: s.distance, target: s.target };
  }
  assert.ok(pose.distance <= SHOT_DEFAULTS.finalDistMax + 1e-9, "portrait distance capped");
});

test("CYBER: a sub-floor user drag is adopted clamped into the bounded range", () => {
  // The renderer feeds the live camera pose back every frame. Inject one
  // sub-floor pose (a user drag into the shared band's floor corner): the
  // planner adopts it for the cooldown beat, clamped into its own elevation
  // bounds — the same precedent as its out-of-range distance cap — and the
  // schedule keeps running finite, bounded.
  const planner = createShotPlanner({ ...BASE, ...CYBER_OBSERVE_FRAME });
  const cands = candidates();
  let pose = null;
  let injected = false;
  const dt = 1 / 30;
  for (let t = dt; t <= 40; t += dt) {
    const shot = planner.plan({ t, aspect: 16 / 9, motion: "full", pose, candidates: cands });
    assert.ok(shot.elevation >= CYBER_OBSERVE_FRAME.elMin - 1e-9,
      `commanded elevation ${shot.elevation} below floor`);
    assert.ok(Number.isFinite(shot.distance));
    if (!injected && t > 5) {
      injected = true;
      pose = { azimuth: shot.azimuth, elevation: 0.32, distance: shot.distance, target: shot.target };
      continue; // the sub-floor drag lands on the NEXT frame
    }
    pose = { azimuth: shot.azimuth, elevation: shot.elevation, distance: shot.distance, target: shot.target };
  }
  assert.ok(injected, "injection point never reached");
});

// ---- 5. the Cyber wide reads the profile --------------------------------------

test("CYBER: the opening wide lands on the profile distance and elevation", () => {
  // No feedback pose ⇒ the planner opens from its default pose: the profile
  // replaces wideDist (38) and defaultEl (48°) for CYBER.
  const planner = createShotPlanner({ ...BASE, ...CYBER_OBSERVE_FRAME });
  const shot = planner.plan({ t: 1 / 60, aspect: 16 / 9, motion: "full", candidates: candidates(false) });
  assert.equal(shot.phase, "hold");
  assert.ok(Math.abs(shot.distance - CYBER_OBSERVE_FRAME.wideDist) < 1e-9,
    `distance ${shot.distance} != ${CYBER_OBSERVE_FRAME.wideDist}`);
  assert.ok(Math.abs(shot.elevation - CYBER_OBSERVE_FRAME.defaultEl) < 1e-9);
  // The shared defaults are untouched underneath.
  assert.equal(SHOT_DEFAULTS.wideDist, 32);
  assert.ok(Math.abs(SHOT_DEFAULTS.defaultEl - (41 * Math.PI) / 180) < 1e-12);
});

test("DUSK: Observe opens at the authored full-canvas wide", () => {
  const planner = createShotPlanner({ ...BASE, ...DUSK_OBSERVE_FRAME });
  const shot = planner.plan({ t: 1 / 60, aspect: 16 / 9, motion: "full", candidates: [] });
  assert.ok(Math.abs(shot.distance - DUSK_OBSERVE_FRAME.wideDist) < 1e-9);
  assert.ok(Math.abs(shot.elevation - DUSK_OBSERVE_FRAME.defaultEl) < 1e-9);
});

test("DUSK: portrait reduced motion can reach the extended distance ceiling", () => {
  const planner = createShotPlanner({ ...BASE, ...DUSK_OBSERVE_FRAME });
  const shot = planner.plan({ t: 1 / 60, aspect: 0.2, motion: "reduced", candidates: [] });
  assert.ok(shot.distance > SHOT_DEFAULTS.finalDistMax);
  assert.ok(Math.abs(shot.distance - DUSK_OBSERVE_FRAME.finalDistMax) < 1e-9);
});

// ---- 6. signature compositions: CYBER lifted, GARDEN/VOLCANO golden -------------

function sigInput(over) {
  return {
    theme: "CYBER",
    sandbox: false,
    now: T0,
    generation: 3,
    subject: { x: 0, y: 0.4, z: 0 },
    focus: { x: 0, z: 0 },
    cx: 0,
    cz: 0,
    window: null,
    cyber: { live: true, avenueStep: 0 },
    garden: null,
    volcano: null,
    ...over,
  };
}

function pool(records, cap = 4) {
  const arr = Array.from({ length: cap }, () => ({ x: 0, y: 0, z: 0, sx: 1, gy: 0.4, kind: "" }));
  records.forEach((r, i) => Object.assign(arr[i], r));
  arr.n = records.length;
  return arr;
}

test("CYBER signature hint: lifted to el 0.5 / dist 30, above the profile floor", () => {
  const out = collectSignatureCandidates(sigInput({}));
  assert.equal(out.length, 1);
  const r = out[0];
  assert.equal(r.id, "sig:cyber:crossing");
  assert.ok(Math.abs(r.frame.az - (-3 * Math.PI / 4)) < 1e-12, "azimuth unchanged (SW→NE)");
  assert.ok(Math.abs(r.frame.el - 0.5) < 1e-12, `el ${r.frame.el} != 0.5`);
  assert.ok(Math.abs(r.frame.dist - 30) < 1e-12, `dist ${r.frame.dist} != 30`);
  // The planner's sanitizeFrame clamps hints into [elMin, elMax] — the hint
  // must sit above the profile floor or the clamp would silently rewrite it.
  assert.ok(r.frame.el >= CYBER_OBSERVE_FRAME.elMin, "hint below the planner floor");
  assert.ok(r.frame.el < 0.6, "still inside the horizon-keeping band");
  assert.ok(r.frame.dist >= SHOT_DEFAULTS.distMin && r.frame.dist <= SHOT_DEFAULTS.finalDistMax);
  // Target composition unchanged: lead room along the x-running chord.
  assert.ok(Math.abs(r.x - (CITY.trackB.x + 4)) < 1e-12);
  assert.ok(Math.abs(r.z - CITY.trackA.z) < 1e-12);
});

test("GARDEN signature composition is byte-identical (el 0.4, span-scaled dist)", () => {
  // Pond at (0,0), torii gate at (5.2,0): drift axis along +x, 55% lead room.
  const out = collectSignatureCandidates(sigInput({
    theme: "GARDEN",
    cyber: { live: false, avenueStep: 0 },
    garden: {
      torii: pool([{ x: 5.2, z: 0, kind: "torii" }]),
      lanterns: pool([]),
      waters: pool([{ x: 0, z: 0, gy: 0.4 }]),
    },
  }));
  assert.equal(out.length, 1);
  const r = out[0];
  assert.equal(r.kind, "drift");
  assert.ok(Math.abs(r.frame.el - 0.4) < 1e-12, `GARDEN el drifted: ${r.frame.el}`);
  // dist = clamp(span · 1.6, 16, 34); span 5.2 ⇒ 8.32 → clamped to 16.
  assert.ok(Math.abs(r.frame.dist - 16) < 1e-12, `GARDEN dist drifted: ${r.frame.dist}`);
  assert.ok(Math.abs(r.frame.az - Math.atan2(-5.2, 0)) < 1e-12);
  assert.ok(Math.abs(r.x - 5.2 * 0.55) < 1e-12, "55% lead room unchanged");
});

test("VOLCANO signature composition is byte-identical (el 0.45, span-scaled dist)", () => {
  // Caldera at (0,0), pier at (24.5,10.6): span ≈ 26.7 ≥ 8 reveal floor.
  const out = collectSignatureCandidates(sigInput({
    theme: "VOLCANO",
    cyber: { live: false, avenueStep: 0 },
    volcano: {
      vents: pool([{ x: 0, z: 0, sx: 5, kind: "crater" }]),
      paths: pool([{ x: 24.5, z: 10.6, y: 0.6, kind: "pier" }]),
    },
  }));
  assert.equal(out.length, 1);
  const r = out[0];
  assert.equal(r.kind, "reveal");
  assert.ok(Math.abs(r.frame.el - 0.45) < 1e-12, `VOLCANO el drifted: ${r.frame.el}`);
  const span = Math.hypot(24.5, 10.6);
  const expectedDist = Math.max(28, Math.min(48, span * 0.7));
  assert.ok(Math.abs(r.frame.dist - expectedDist) < 1e-9, `VOLCANO dist drifted: ${r.frame.dist}`);
});

// ---- 7. session wiring: per-watch resolution + object-form compatibility ---------

test("session resolves the framing profile per watch (enter-time function opts)", () => {
  let theme = "CYBER";
  const session = createObserveSession(() => ({ ...BASE, ...observeFrameOpts(theme) }));
  const cands = candidates(false);

  session.enter(0);
  const cyberShot = session.frame({ t: 1 / 60, aspect: 16 / 9, motion: "full", candidates: cands });
  assert.ok(Math.abs(cyberShot.distance - CYBER_OBSERVE_FRAME.wideDist) < 1e-9,
    "first watch framed with the CYBER profile");
  session.exit(1000);

  theme = "GARDEN";
  session.enter(2000);
  const gardenShot = session.frame({ t: 2000 + 1 / 60, aspect: 16 / 9, motion: "full", candidates: cands });
  assert.ok(Math.abs(gardenShot.distance - SHOT_DEFAULTS.wideDist) < 1e-9,
    "next watch framed with the shared bounds");
  session.exit(3000);
});

test("session object-form opts still work unchanged (backward compatibility)", () => {
  const session = createObserveSession({ ...BASE });
  session.enter(0);
  const shot = session.frame({ t: 1 / 60, aspect: 16 / 9, motion: "full", candidates: candidates(false) });
  assert.ok(Math.abs(shot.distance - SHOT_DEFAULTS.wideDist) < 1e-9);
  assert.ok(shot.elevation >= BASE.elMin && shot.elevation <= BASE.elMax);
  session.exit(1000);
});