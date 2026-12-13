// Signature-frame (hint) contract tests — worm#124 planner extension.
//
// The A2 planner gained ONE additive behavior: a HOLD/FOLLOW entry whose
// subject carries a `frame` hint eases az/el/dist toward the composed
// preference over a bounded smoothstep. These tests encode the contracts:
//  1. A hinted hold converges on the preferred pose by the entry boundary.
//  2. The bias never exceeds the planner's own speed caps (a convex blend of
//     two capped rates is capped) — the takeover re-bind keeps that true
//     after an adopted pose replaces `from`.
//  3. Frameless and garbage-frame candidates schedule byte-identically to the
//     pre-#124 planner (the extension is additive; proven separately by the
//     200 s frameless trace diff against the captured baseline).
//  4. Out-of-range hints clamp into the planner's own bounds.
//  5. Arcs keep the seeded sweep — never biased, same durations as frameless.
//  6. Reduced motion ignores hints (static framing, frozen azimuth).
//  7. 30/60 Hz parity holds with hints on (the bias is a pure function of
//     (entry, t) over the logically-anchored timeline).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createShotPlanner,
  SHOT_PHASE,
  MOTION,
  SHOT_DEFAULTS,
  shortestAngleDelta,
} from "../src/shot-planner.js";

const D = SHOT_DEFAULTS;
const EPS = 1e-6;

// One hinted subject: a far corner composition (az 1.0, el 0.55, dist 30).
// easeDur = max(2, 1.5·|Δaz|/maxAzSpeed, 1.5·|Δel|/maxElSpeed,
// 1.5·|Δdist|/maxDistSpeed) from the planner default pose
// (az π−0.2 ≈ 2.9416, el 41° ≈ 0.7156, dist 32):
//   az: 1.5·1.9416/0.3 ≈ 9.708 s  <  holdMinS (12) ⇒ durS = seeded hold,
//   so the bias blend completes (p = 1) strictly before the boundary.
const HINTED = [{ id: "sig", x: 20, y: 0.4, z: 10, frame: { az: 1.0, el: 0.55, dist: 30 } }];
const FRAMELESS = [{ id: "sig", x: 20, y: 0.4, z: 10 }];
const GARBAGE = [{
  id: "sig", x: 20, y: 0.4, z: 10,
  frame: { az: "north", el: Infinity, dist: null, bogus: true },
}];

function drive(planner, candidates, toS, hz, poseFn) {
  const samples = [];
  const n = Math.round(toS * hz);
  for (let i = 0; i <= n; i++) {
    const t = i / hz;
    const pose = poseFn ? poseFn(t, samples) : null;
    const shot = planner.plan({ t, aspect: 16 / 9, motion: MOTION.FULL, pose, candidates });
    samples.push({ t, shot });
  }
  return samples;
}

function freshPlanner(opts) {
  return createShotPlanner({ seed: 121, ...opts });
}

/** Last sample of the first shotId (the convergence point at the boundary). */
function firstShotEnd(samples) {
  const id = samples[0].shot.shotId;
  let last = null;
  for (const s of samples) {
    if (s.shot.shotId !== id) break;
    last = s;
  }
  return last;
}

/** Max per-axis rate (units/s) across consecutive samples, az wrapped. */
function maxRates(samples) {
  let az = 0, el = 0, dist = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    if (dt <= 0) continue;
    const a = samples[i].shot, b = samples[i - 1].shot;
    az = Math.max(az, Math.abs(shortestAngleDelta(b.azimuth, a.azimuth)) / dt);
    el = Math.max(el, Math.abs(a.elevation - b.elevation) / dt);
    dist = Math.max(dist, Math.abs(a.distance - b.distance) / dt);
  }
  return { az, el, dist };
}

function spanOfFirstArc(samples) {
  let start = null, end = null;
  for (const s of samples) {
    if (s.shot.phase === SHOT_PHASE.ARC) {
      if (start === null) start = s.t;
      end = s.t;
    } else if (start !== null) break;
  }
  return { span: end - start, start };
}

// 1+2. The hinted hold converges on the composition, inside the speed caps.

test("hinted HOLD eases to the preferred az/el/dist and completes before the boundary", () => {
  const p = freshPlanner();
  const samples = drive(p, HINTED, 40, 20); // 0.05 s grid
  assert.equal(samples[0].shot.phase, SHOT_PHASE.HOLD);
  assert.equal(samples[0].shot.targetId, "sig");
  const end = firstShotEnd(samples);
  assert.ok(end, "first shot has an end sample");
  // p === 1 at the boundary (easeDur 9.708 < durS ≥ holdMinS): exact blend.
  assert.ok(Math.abs(shortestAngleDelta(end.shot.azimuth, 1.0)) < EPS, `az ${end.shot.azimuth}`);
  assert.ok(Math.abs(end.shot.elevation - 0.55) < EPS, `el ${end.shot.elevation}`);
  assert.ok(Math.abs(end.shot.distance - 30) < EPS, `dist ${end.shot.distance}`);
  // Monotone approach within the hinted hold — no overshoot past the
  // preferred values (later shots sweep by design; the contract is the bias).
  const id0 = samples[0].shot.shotId;
  let prevAz = samples[0].shot.azimuth;
  for (const s of samples) {
    if (s.shot.shotId !== id0) break;
    const d = shortestAngleDelta(prevAz, s.shot.azimuth);
    assert.ok(d <= EPS, "azimuth moves monotonically toward the hint");
    prevAz = s.shot.azimuth;
  }
  // Speed caps hold across the whole biased run (peak smoothstep rate is
  // 1.5× the mean; the ease span was constructed to keep it inside caps).
  const rates = maxRates(samples);
  assert.ok(rates.az <= D.maxAzSpeed + EPS, `az rate ${rates.az}`);
  assert.ok(rates.el <= D.maxElSpeed + EPS, `el rate ${rates.el}`);
  assert.ok(rates.dist <= D.maxDistSpeed + EPS, `dist rate ${rates.dist}`);
});

// 3. Additivity: garbage frames are rejected per axis ⇒ identical schedule.

test("garbage frames are ignored — schedule identical to frameless", () => {
  const a = drive(freshPlanner(), FRAMELESS, 120, 10);
  const b = drive(freshPlanner(), GARBAGE, 120, 10);
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    const sa = a[i].shot, sb = b[i].shot;
    assert.equal(sa.shotId, sb.shotId, `t=${a[i].t}`);
    assert.equal(sa.phase, sb.phase, `t=${a[i].t}`);
    assert.equal(sa.targetId, sb.targetId, `t=${a[i].t}`);
    assert.ok(Math.abs(sa.azimuth - sb.azimuth) < 1e-12, `az t=${a[i].t}`);
    assert.ok(Math.abs(sa.elevation - sb.elevation) < 1e-12, `el t=${a[i].t}`);
    assert.ok(Math.abs(sa.distance - sb.distance) < 1e-12, `dist t=${a[i].t}`);
  }
});

// 4. Out-of-range hints clamp into the planner's own bounds — never NaN.

test("out-of-range hints clamp to elMin/elMax and distMin/finalDistMax", () => {
  const clamped = [{
    id: "sig", x: 20, y: 0.4, z: 10,
    frame: { az: 1e9, el: 5, dist: 1e6 },
  }];
  const p = freshPlanner();
  const samples = drive(p, clamped, 45, 20);
  for (const s of samples) {
    assert.ok(Number.isFinite(s.shot.azimuth) && Number.isFinite(s.shot.elevation)
      && Number.isFinite(s.shot.distance), "no NaN/Inf ever emitted");
    assert.ok(s.shot.elevation >= D.elMin - EPS && s.shot.elevation <= D.elMax + EPS);
    assert.ok(s.shot.distance >= D.distMin - EPS && s.shot.distance <= D.finalDistMax + EPS);
  }
  const end = firstShotEnd(samples);
  // easeDur is dominated by the dist term (1.5·28/2 = 21 s) ⇒ durS = 21 s and
  // the boundary lands mid-grid: the last pre-boundary sample sits δ ≤ 0.05 s
  // short of p = 1, so convergence is asserted at the smoothstep's tail
  // tolerance (1−p ≈ 3(δ/easeDur)² ⇒ ≤ 1.5e-4 on el, still ≪ the 3.5 rad of
  // headroom the raw unclamped hints commanded).
  assert.ok(Math.abs(end.shot.elevation - D.elMax) < 1e-3, `el ${end.shot.elevation}`);
  assert.ok(Math.abs(end.shot.distance - D.finalDistMax) < 1e-3, `dist ${end.shot.distance}`);
});

// 5. Arcs keep the seeded sweep: same durations as the frameless run.

test("ARC entries are never biased — same seeded durations as frameless", () => {
  const fine = 200; // 0.005 s grid: quantization ≪ any duration difference
  const a = spanOfFirstArc(drive(freshPlanner(), FRAMELESS, 120, fine));
  const b = spanOfFirstArc(drive(freshPlanner(), HINTED, 120, fine));
  assert.ok(a.span > 0 && b.span > 0, "both runs reach an arc");
  // The arc's deltas and speed-bound extension are functions of the seed and
  // the (identical) candidate positions — a bias on the arc would change them.
  assert.ok(Math.abs(a.span - b.span) < 0.006, `arc spans ${a.span} vs ${b.span}`);
});

test("source contract: bias attaches only to non-arc entries, reduced ignores it", () => {
  const src = readFileSync(fileURLToPath(new URL("../src/shot-planner.js", import.meta.url)), "utf8");
  // The makeEntry guard: arcs are excluded from bias attachment.
  assert.ok(src.includes("entry.phase !== SHOT_PHASE.ARC && entry.targetId !== null && valid.length"),
    "bias guard present");
  // The bias machinery exists and the takeover re-bind recomputes the span.
  assert.ok(src.includes("function makeBias("), "makeBias present");
  assert.ok(src.includes("function applyBias("), "applyBias present");
  assert.ok(src.includes("e.bias.easeDur = makeBias(e.from, e.bias.hint).easeDur"),
    "resolveCooldown re-binds the bias against the adopted pose");
  // reducedShot (the reduced-motion frame) never blends a bias.
  const i = src.indexOf("function reducedShot(");
  assert.ok(i > 0);
  const body = src.slice(i, src.indexOf("\n  function ", i + 1));
  assert.ok(!body.includes("applyBias"), "reduced motion never applies the bias");
});

// 6. Reduced motion: static framing — the hint is ignored entirely.

test("reduced motion ignores hints — azimuth frozen for the whole run", () => {
  const p = createShotPlanner({ seed: 121 });
  const samples = [];
  for (let i = 0; i <= 600; i++) {
    const t = i * 0.1;
    const shot = p.plan({ t, aspect: 16 / 9, motion: MOTION.REDUCED, pose: null, candidates: HINTED });
    samples.push(shot);
  }
  const azs = new Set(samples.map((s) => s.azimuth.toFixed(12)));
  assert.equal(azs.size, 1, `azimuth must be frozen, saw ${azs.size} values`);
  // The frozen frame is the planner default — NOT the preferred azimuth.
  assert.ok(Math.abs(shortestAngleDelta(samples[0].azimuth, 1.0)) > 0.5,
    "reduced framing never chases the hint");
});

// 2b. Takeover: the adopted pose replaces `from` — the bias span re-binds so
// the rate caps still hold (without the re-bind the larger Δaz would ease
// inside the stale span and exceed maxAzSpeed).

test("adopted pose re-binds the bias span — rate caps survive takeover", () => {
  // Tiny seeded holds (2–3 s) make the bias extension dominate durS, so a
  // stale span after adoption would visibly exceed the az cap.
  const p = freshPlanner({ holdMinS: 2, holdMaxS: 3 });
  const holder = { shot: null };
  let adopted = false; // the deviation is fed exactly once (user gesture)
  const adoptedAt = 1.05;
  const samples = [];
  const n = Math.round(30 * 20);
  for (let i = 0; i <= n; i++) {
    const t = i * 0.05;
    let pose = null;
    if (!adopted && t >= adoptedAt && holder.shot) {
      adopted = true;
      // Deviate on azimuth only: 0.3 rad ≫ takeoverAzRad (0.05) ⇒ adopt.
      pose = {
        azimuth: holder.shot.azimuth + 0.3,
        elevation: holder.shot.elevation,
        distance: holder.shot.distance,
        target: { x: holder.shot.target.x, y: holder.shot.target.y, z: holder.shot.target.z },
      };
    }
    const shot = p.plan({ t, aspect: 16 / 9, motion: MOTION.FULL, pose, candidates: HINTED });
    holder.shot = shot;
    samples.push({ t, shot });
  }
  assert.ok(adopted, "takeover was exercised");
  // Planner motion after the cooldown resolves stays inside the caps — the
  // re-bound ease span absorbs the larger Δaz introduced by the adopted pose
  // (without the re-bind the stale 9.7 s span would ease 1.5·2.18/9.7 ≈ 0.34
  // rad/s > maxAzSpeed 0.3). The adopted pose itself is verbatim by design
  // (user input is not planner motion), so the window starts at resolution.
  const resumeAt = 3.55; // adoptedAt + cooldownS on the sample grid
  const from = samples.findIndex((s) => s.t >= resumeAt - 1e-9);
  const rates = maxRates(samples.slice(from));
  assert.ok(rates.az <= D.maxAzSpeed + EPS, `az rate after adopt ${rates.az}`);
  assert.ok(rates.el <= D.maxElSpeed + EPS, `el rate after adopt ${rates.el}`);
  assert.ok(rates.dist <= D.maxDistSpeed + EPS, `dist rate after adopt ${rates.dist}`);
  // The composition still completes: the re-anchored entry (original shot id)
  // replays from the adopted pose with the re-bound span and converges on the
  // preferred pose by its (extended) boundary.
  const id0 = samples[0].shot.shotId;
  let conv = null;
  let seenResume = false;
  for (const s of samples) {
    if (s.t < resumeAt) continue;
    if (s.shot.shotId === id0) { seenResume = true; conv = s; }
    else if (seenResume) break;
  }
  assert.ok(seenResume && conv, "re-anchored entry resumed after the cooldown");
  assert.ok(Math.abs(shortestAngleDelta(conv.shot.azimuth, 1.0)) < 1e-3,
    `az converged ${conv.shot.azimuth}`);
  assert.ok(Math.abs(conv.shot.elevation - 0.55) < 1e-3, `el converged ${conv.shot.elevation}`);
  assert.ok(Math.abs(conv.shot.distance - 30) < 1e-3, `dist converged ${conv.shot.distance}`);
});

// 7. Parity: hints are rate-independent (logical timeline, pure (entry, t)).

test("30/60 Hz parity with hints on (static candidates ⇒ exact event timeline)", () => {
  const a = drive(freshPlanner(), HINTED, 120, 30);
  const b = drive(freshPlanner(), HINTED, 120, 60);
  for (let i = 0; i < a.length; i++) {
    const sa = a[i].shot;
    const sb = b[2 * i].shot; // common sample times
    assert.equal(sa.shotId, sb.shotId, `t=${a[i].t}`);
    assert.equal(sa.phase, sb.phase, `t=${a[i].t}`);
    assert.ok(Math.abs(shortestAngleDelta(sa.azimuth, sb.azimuth)) < EPS, `az t=${a[i].t}`);
    assert.ok(Math.abs(sa.elevation - sb.elevation) < EPS, `el t=${a[i].t}`);
    assert.ok(Math.abs(sa.distance - sb.distance) < EPS, `dist t=${a[i].t}`);
    assert.ok(Math.abs(sa.target.x - sb.target.x) < EPS && Math.abs(sa.target.z - sb.target.z) < EPS);
  }
});