// Loaded-site candidate contract tests (worm#192, H7).
//
// Issue work items under test:
//  1. "Publish one bounded loaded-site candidate per active flagship:
//     crane-to-truss, stair-to-lantern, or channel-to-breakwater. Include
//     stable identity, generation, center/radius and expiry; no retained
//     meshes. Only use live confirmed changes, never historical catch-up as
//     a fresh event."
//  2. "Let the existing planner finish its hold, frame a readable action and
//     return to a wide. Skip missing, clipped or stale subjects."
//  Acceptance: "Test old hydration, event bursts, vanished anchors, replay
//  and immediate takeover."
//
// The module under test is pure and DOM-free: every scenario is a synthetic
// pose stream, so the contracts below replay exactly. Arena centers mirror
// the frozen authored art (SITE_ART / CEDAR_ART / SHORE_RUN) — recomputed
// from those modules in the assertions, never retyped.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createSiteWatch,
  SITE_KIND,
  SITE_RADIUS,
  SITE_TTL_MS,
  SITE_GAP_MS,
  SITE_ARENA_CENTER,
} from "../src/site-watch.js";
import { SITE_ART } from "../src/landmark-site.js";
import { CEDAR_ART } from "../src/decor/garden-cedar.js";
import { VOLCANO_CHANNEL_SEGMENTS } from "../src/volcano-seasons.js";
import { createShotPlanner, MOTION, SHOT_DEFAULTS as D } from "../src/shot-planner.js";

const T0 = 1000; // fake clock origin (ms)

// ---- harness ---------------------------------------------------------------

/** A minimal shape-compatible LandmarkPose (the watch reads three fields). */
function pose(over) {
  const o = over || {};
  const outcomes = o.outcomes || [];
  return {
    site_id: o.site_id === undefined ? "cyber:1337" : o.site_id,
    revision: o.revision === undefined ? 1 : o.revision,
    recent_outcomes: outcomes.map((id) => ({
      id: typeof id === "string" ? id : id.id,
      kind: "WORK", cycle: 1, revision: 1, bay: "", seam: "",
    })),
  };
}

function ctx(over) {
  return {
    theme: "CYBER",
    sandbox: false,
    nowMs: T0 + 500,
    site: { x: 17.46, y: 2.26, z: 0.45 },
    ...over,
  };
}

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

/** Baseline the watch at T0, then land one live change at T0+1000. */
function watchWithOneChange(over) {
  const w = createSiteWatch();
  w.observePose(pose({ outcomes: ["out:1:1"] }), T0);
  w.observePose(pose({ outcomes: ["out:1:1", "out:1:2"], revision: 2 }), T0 + 1000);
  return w;
}

// ---- 1. old hydration: first contact is history ----------------------------

test("old hydration: first contact with a full ring is history, never a fresh event", () => {
  const w = createSiteWatch();
  // A fully built site arriving at first contact (the ring is the baseline).
  w.observePose(pose({
    outcomes: ["out:1:1", "out:1:2", "out:1:3", "out:2:1", "out:2:2"],
    revision: 7,
  }), T0);
  assert.equal(w.snapshot().generation, 0);
  assert.equal(w.candidates(ctx()), null);
  // Repeating the same pose is still history (no double baseline counted as news).
  w.observePose(pose({ outcomes: ["out:1:1", "out:1:2", "out:1:3", "out:2:1", "out:2:2"], revision: 7 }), T0 + 500);
  assert.equal(w.candidates(ctx({ nowMs: T0 + 900 })), null);
});

// ---- 2. a live confirmed change publishes one bounded candidate ------------

test("a new outcome publishes one frozen candidate with identity/generation/center/radius/expiry", () => {
  const w = watchWithOneChange();
  const snap = w.snapshot();
  assert.equal(snap.generation, 1);
  const c = w.candidates(ctx({ nowMs: T0 + 1500 }));
  assert.ok(c, "candidate published");
  assert.equal(c.id, "site:cyber:1337");     // stable per-site identity
  assert.equal(c.generation, 1);
  assert.equal(c.theme, "CYBER");
  assert.equal(c.kind, SITE_KIND.CYBER);
  assert.equal(c.kind, "crane-to-truss");
  assert.deepEqual({ x: c.x, y: c.y, z: c.z }, ctx().site); // copied values, not references
  assert.equal(c.radius, SITE_RADIUS.CYBER);
  assert.equal(c.expiresAt, (T0 + 1000 + SITE_TTL_MS) / 1000);
  assert.deepEqual(c.frame, { az: 0.7, el: 0.9, dist: 12 });
  // Frozen plain data — no retained meshes, no mutable fields.
  assert.ok(Object.isFrozen(c));
  assert.ok(Object.isFrozen(c.frame));
  assert.throws(() => { c.generation = 99; }, TypeError);
});

test("the pose stream is read-only — poses are never mutated or retained", () => {
  const w = createSiteWatch();
  const p1 = deepFreeze(pose({ outcomes: ["out:1:1"] }));
  const p2 = deepFreeze(pose({ outcomes: ["out:1:1", "out:1:2"], revision: 2 }));
  w.observePose(p1, T0);
  w.observePose(p2, T0 + 1000);
  // Strict mode: any mutation of a frozen pose would have thrown. Values intact:
  assert.equal(p1.recent_outcomes.length, 1);
  assert.equal(p2.revision, 2);
  assert.ok(w.candidates(ctx({ nowMs: T0 + 1500 })));
});

// ---- 3. event bursts collapse to one generation -----------------------------

test("event bursts: many outcomes in one poll are ONE live event", () => {
  const w = createSiteWatch();
  w.observePose(pose({ outcomes: ["a"] }), T0);
  // A storm-repair burst lands inside a single poll.
  w.observePose(pose({ outcomes: ["a", "b", "c", "d", "e"], revision: 4 }), T0 + 1000);
  assert.equal(w.snapshot().generation, 1);
  // The same ring on the next poll is not another event.
  w.observePose(pose({ outcomes: ["a", "b", "c", "d", "e"], revision: 4 }), T0 + 1500);
  assert.equal(w.snapshot().generation, 1);
  assert.ok(w.candidates(ctx({ nowMs: T0 + 2000 })));
});

test("a revision bump without new outcome ids is a live change", () => {
  const w = createSiteWatch();
  w.observePose(pose({ outcomes: ["a"], revision: 3 }), T0);
  w.observePose(pose({ outcomes: ["a"], revision: 4 }), T0 + 1000);
  assert.equal(w.snapshot().generation, 1);
});

// ---- 4. bounded expiry + refresh --------------------------------------------

test("the candidate window is bounded: it expires unread if not framed", () => {
  const w = watchWithOneChange();
  assert.ok(w.candidates(ctx({ nowMs: T0 + 1000 + SITE_TTL_MS }))); // boundary inclusive
  assert.equal(w.candidates(ctx({ nowMs: T0 + 1001 + SITE_TTL_MS })), null);
});

test("a new change refreshes the window and bumps the generation", () => {
  const w = createSiteWatch();
  w.observePose(pose({ outcomes: ["a"] }), T0);
  w.observePose(pose({ outcomes: ["a", "b"], revision: 2 }), T0 + 1000);
  assert.ok(w.candidates(ctx({ nowMs: T0 + 1500 })));
  // Keep the feed alive while the site is quiet (as the renderer does every
  // frame), then a change lands late in the first window → fresh window.
  for (let t = T0 + 2000; t < T0 + 40_000; t += 1000) {
    w.observePose(pose({ outcomes: ["a", "b"], revision: 2 }), t);
  }
  w.observePose(pose({ outcomes: ["a", "b", "c"], revision: 3 }), T0 + 40_000);
  const c = w.candidates(ctx({ nowMs: T0 + 40_500 }));
  assert.ok(c);
  assert.equal(c.generation, 2);
  assert.equal(c.expiresAt, (T0 + 40_000 + SITE_TTL_MS) / 1000);
});

// ---- 5. once per generation, stable identity --------------------------------

test("each generation frames at most once; the site id is stable across generations", () => {
  const w = createSiteWatch();
  w.observePose(pose({ outcomes: ["a"] }), T0);
  w.observePose(pose({ outcomes: ["a", "b"], revision: 2 }), T0 + 1000);
  const c1 = w.candidates(ctx({ nowMs: T0 + 1500 }));
  assert.ok(c1);
  w.observeFramed(c1.id);
  assert.equal(w.candidates(ctx({ nowMs: T0 + 2000 })), null, "framed generation is not re-published");
  // Keep the feed alive while quiet, then a later live change re-publishes —
  // same stable id, new generation.
  for (let t = T0 + 3000; t < T0 + 60_000; t += 1000) {
    w.observePose(pose({ outcomes: ["a", "b"], revision: 2 }), t);
  }
  w.observePose(pose({ outcomes: ["a", "b", "c"], revision: 3 }), T0 + 60_000);
  const c2 = w.candidates(ctx({ nowMs: T0 + 60_500 }));
  assert.ok(c2);
  assert.equal(c2.id, c1.id);
  assert.equal(c2.generation, 2);
  // An unrelated target id does not consume the generation.
  w.observeFramed("worm");
  assert.ok(w.candidates(ctx({ nowMs: T0 + 61_000 })));
});

// ---- 6. vanished anchors / unloaded sites ------------------------------------

test("a vanished or unloaded site publishes nothing (skip missing subjects)", () => {
  const w = watchWithOneChange();
  assert.ok(w.candidates(ctx({ nowMs: T0 + 1500 })));
  // Evicted from the streamed window / anchor gone:
  assert.equal(w.candidates(ctx({ nowMs: T0 + 1500, site: null })), null);
  assert.equal(w.candidates(ctx({ nowMs: T0 + 1500, site: { x: NaN, y: 0, z: 0 } })), null);
  // The site streams back inside the window → still publishable (not framed yet).
  assert.ok(w.candidates(ctx({ nowMs: T0 + 2000 })));
});

// ---- 7. feed gaps: catch-up is never news ------------------------------------

test("a feed gap re-baselines silently — catch-up during a takeover is never a fresh event", () => {
  const w = createSiteWatch();
  w.observePose(pose({ outcomes: ["a"] }), T0);
  // The viewer looks away (manual takeover / hidden tab / Observe off) and the
  // site keeps progressing; on return the ring shows catch-up:
  w.observePose(pose({ outcomes: ["a", "b", "c", "d", "e"], revision: 9 }), T0 + SITE_GAP_MS + 1);
  assert.equal(w.snapshot().generation, 0, "re-baselined, silent");
  assert.equal(w.candidates(ctx({ nowMs: T0 + SITE_GAP_MS + 500 })), null);
  // Only a change AFTER the return is news:
  w.observePose(pose({ outcomes: ["a", "b", "c", "d", "e", "f"], revision: 10 }), T0 + SITE_GAP_MS + 2000);
  assert.equal(w.snapshot().generation, 1);
});

test("a gap just under the horizon keeps the watch live (short takeovers stay framed)", () => {
  const w = createSiteWatch();
  w.observePose(pose({ outcomes: ["a"] }), T0);
  w.observePose(pose({ outcomes: ["a", "b"], revision: 2 }), T0 + SITE_GAP_MS - 1000);
  assert.equal(w.snapshot().generation, 1, "no re-baseline under the gap horizon");
});

// ---- 8. replay / world switch / theme hop ------------------------------------

test("reset() clears the watch — replay and world switches re-baseline as history", () => {
  const w = watchWithOneChange();
  assert.ok(w.candidates(ctx({ nowMs: T0 + 1500 })));
  w.reset("replay-seek");
  assert.equal(w.snapshot().generation, 0);
  assert.equal(w.candidates(ctx({ nowMs: T0 + 2000 })), null);
  // The same pose after the reset is a first contact again (history).
  w.observePose(pose({ outcomes: ["out:1:1", "out:1:2"], revision: 2 }), T0 + 3000);
  assert.equal(w.snapshot().generation, 0);
  assert.equal(w.candidates(ctx({ nowMs: T0 + 3500 })), null);
});

test("a different site_id re-baselines silently (world switch without reset)", () => {
  const w = watchWithOneChange();
  w.observePose(pose({ site_id: "garden:42", outcomes: ["out:1:1"], revision: 1 }), T0 + 2000);
  assert.equal(w.snapshot().generation, 0);
  assert.equal(w.candidates(ctx({ theme: "GARDEN", site: { x: 6, y: 2.3, z: 15.2 } })), null);
});

// ---- 9. theme gates ------------------------------------------------------------

test("only the three flagship themes publish; VOLCANO is arena-only", () => {
  for (const theme of ["DECOY", "", undefined, null]) {
    const w = watchWithOneChange();
    assert.equal(w.candidates(ctx({ theme })), null, `theme ${String(theme)} must not publish`);
  }
  const wv = createSiteWatch();
  wv.observePose(pose({ site_id: "volcano:9", outcomes: ["a"] }), T0);
  wv.observePose(pose({ site_id: "volcano:9", outcomes: ["a", "b"], revision: 2 }), T0 + 1000);
  const site = { x: -18.15, y: 0.26, z: -15.15 };
  assert.ok(wv.candidates(ctx({ theme: "VOLCANO", sandbox: false, site })));
  assert.equal(wv.candidates(ctx({ theme: "VOLCANO", sandbox: true, site })), null,
    "the harbor is arena-only geography — the VOLCANO sandbox has no landmark site");
});

// ---- 10. malformed input is ignored, never fatal -------------------------------

test("malformed poses and clocks are ignored without throwing", () => {
  const w = createSiteWatch();
  w.observePose(null, T0);
  w.observePose({}, T0);
  w.observePose({ site_id: "", revision: 1, recent_outcomes: [] }, T0);
  w.observePose({ site_id: "x", revision: -1, recent_outcomes: [] }, T0);
  w.observePose({ site_id: "x", revision: 1, recent_outcomes: [null] }, T0);
  w.observePose(pose({ outcomes: ["a"] }), NaN);
  assert.equal(w.snapshot().generation, 0);
  assert.equal(w.candidates(ctx({ nowMs: NaN })), null);
  // A valid feed afterwards still works.
  w.observePose(pose({ outcomes: ["a"] }), T0 + 100);
  w.observePose(pose({ outcomes: ["a", "b"], revision: 2 }), T0 + 1100);
  assert.ok(w.candidates(ctx({ nowMs: T0 + 1500 })));
});

// ---- 11. arena centers derive from the frozen art (no drift) -------------------

test("arena centers are recomputed from the frozen authored geometry", () => {
  // CYBER: midpoint of the hoist axis (yard → seat).
  assert.deepEqual(SITE_ARENA_CENTER.CYBER, {
    x: (SITE_ART.seat.x + SITE_ART.yard.x) / 2,
    y: (SITE_ART.seat.y + SITE_ART.yard.y) / 2,
    z: (SITE_ART.seat.z + SITE_ART.yard.z) / 2,
  });
  // GARDEN: midpoint of the cedar base and the shrine-seat lantern volume.
  assert.deepEqual(SITE_ARENA_CENTER.GARDEN, {
    x: (CEDAR_ART.base.x + CEDAR_ART.seat.x) / 2,
    y: (CEDAR_ART.base.ground + CEDAR_ART.seat.y) / 2,
    z: (CEDAR_ART.base.z + CEDAR_ART.seat.z) / 2,
  });
  // VOLCANO: SHORE_RUN channel midpoint.
  const shore = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === "SHORE_RUN");
  assert.ok(shore, "the frozen segment contract keeps SHORE_RUN");
  assert.deepEqual(SITE_ARENA_CENTER.VOLCANO, {
    x: (shore.from.x + shore.to.x) / 2,
    y: (shore.from.y + shore.to.y) / 2,
    z: (shore.from.z + shore.to.z) / 2,
  });
});

// ---- 12. planner integration: finish the hold, frame, return -------------------

function poseOf(shot) {
  return {
    azimuth: shot.azimuth,
    elevation: shot.elevation,
    distance: shot.distance,
    target: { x: shot.target.x, y: shot.target.y, z: shot.target.z },
  };
}

const SITE_ID = "site:cyber:1337";
const SITE_CANDIDATE = Object.freeze({
  id: SITE_ID,
  x: SITE_ARENA_CENTER.CYBER.x,
  y: SITE_ARENA_CENTER.CYBER.y,
  z: SITE_ARENA_CENTER.CYBER.z,
  radius: SITE_RADIUS.CYBER,
  frame: Object.freeze({ az: 0.7, el: 0.9, dist: 12 }),
});

/**
 * Drive a planner over a synthetic grid. scenario(t, lastShot) may return
 * { candidates } overrides; the previous output pose is fed back otherwise.
 */
function runPlanner({ seed = 121, fromS = 0, toS = 600, hz = 30, scenario = () => ({}) }) {
  const planner = createShotPlanner({ seed });
  const samples = [];
  let lastPose = null;
  const n = Math.round((toS - fromS) * hz);
  for (let k = 0; k <= n; k++) {
    const t = fromS + k / hz;
    const over = scenario(t, samples.length ? samples[samples.length - 1].shot : null) || {};
    const shot = planner.plan({
      t,
      aspect: 16 / 9,
      motion: MOTION.FULL,
      pose: lastPose,
      candidates: over.candidates === undefined
        ? [{ id: "worm", x: 0, y: 0.4, z: 0 }, { id: "wide", x: 6, y: 0.4, z: -4 }, SITE_CANDIDATE]
        : over.candidates,
    });
    lastPose = poseOf(shot);
    samples.push({ t, shot });
  }
  return { planner, samples };
}

test("the planner finishes its hold, then frames the site at a selection — and moves on", () => {
  // (a) With the site candidate in the pool from the start, a long seeded run
  // eventually resolves a selection to the site (the draw is a pure function
  // of the attempt counter, so every pool member is reachable).
  const run = runPlanner({ toS: 900 });
  const siteSamples = run.samples.filter((s) => s.shot.targetId === SITE_ID);
  assert.ok(siteSamples.length > 0, "the site is framed at some selection event within the run");
  // The frame hint lands the target on the site center (readable action).
  // The first site sample may still be easing from the previous target, so
  // check the converged offset across the whole site shot.
  let minOffset = Infinity;
  for (const s of siteSamples) {
    const off = Math.hypot(
      s.shot.target.x - SITE_CANDIDATE.x,
      s.shot.target.z - SITE_CANDIDATE.z,
    );
    if (off < minOffset) minOffset = off;
  }
  assert.ok(minOffset < 2, `target converges on the site (min offset ${minOffset.toFixed(2)})`);
  // (b) "Return to a wide": after the site shot the schedule moves on — a
  // later selection targets something else (no permanent capture).
  const after = run.samples.slice(run.samples.indexOf(siteSamples[0]) + 1)
    .some((s) => s.shot.targetId !== null && s.shot.targetId !== SITE_ID);
  assert.ok(after, "the schedule returns to other subjects after the site shot");
});

test("a candidate appearing mid-hold never interrupts the running shot", () => {
  // The pool starts WITHOUT the site; at t=15s (mid first hold, holds are
  // 12–22s) it appears. The running shot must not be cut or re-selected.
  const base = [{ id: "worm", x: 0, y: 0.4, z: 0 }, { id: "wide", x: 6, y: 0.4, z: -4 }];
  const withSite = [...base, SITE_CANDIDATE];
  const run = runPlanner({ toS: 60, scenario: (t) => ({ candidates: t < 15 ? base : withSite }) });
  // Find the sample straddling the injection.
  let prev = null;
  for (const s of run.samples) {
    if (prev && prev.t < 15 && s.t >= 15) {
      assert.equal(s.shot.shotId, prev.shot.shotId, "the injection does not start a new shot");
      assert.equal(s.shot.targetId, prev.shot.targetId, "the running hold is not re-targeted");
      break;
    }
    prev = s;
  }
});

test("a vanished candidate mid-session is skipped without error (bounded reframe)", () => {
  // The site is in the pool, then the anchor evicts (candidate disappears),
  // then it streams back. The planner never throws and keeps scheduling.
  const run = runPlanner({
    toS: 300,
    scenario: (t) => ({
      candidates: t < 100
        ? [{ id: "worm", x: 0, y: 0.4, z: 0 }, { id: "wide", x: 6, y: 0.4, z: -4 }, SITE_CANDIDATE]
        : [{ id: "worm", x: 0, y: 0.4, z: 0 }, { id: "wide", x: 6, y: 0.4, z: -4 }],
    }),
  });
  assert.ok(run.samples.length > 0);
  for (const s of run.samples) {
    assert.ok(Number.isFinite(s.shot.azimuth) && Number.isFinite(s.shot.elevation) && Number.isFinite(s.shot.distance));
    assert.ok(Number.isFinite(s.shot.target.x) && Number.isFinite(s.shot.target.y) && Number.isFinite(s.shot.target.z));
  }
});

test("immediate takeover: after a feed gap the stale candidate is gone, no error", () => {
  // Machine level: the watch is fed, the viewer takes over (no feeds) past
  // the gap horizon, then returns. The pre-takeover candidate must not be
  // re-published as fresh news.
  const w = watchWithOneChange();
  assert.ok(w.candidates(ctx({ nowMs: T0 + 1500 })));
  w.observePose(pose({ outcomes: ["out:1:1", "out:1:2", "out:2:1"], revision: 5 }), T0 + SITE_GAP_MS + 2000);
  assert.equal(w.snapshot().generation, 0);
  assert.equal(w.candidates(ctx({ nowMs: T0 + SITE_GAP_MS + 2500 })), null);
  // Planner level: a candidate list that simply lacks the site keeps running.
  const run = runPlanner({
    toS: 120,
    scenario: () => ({ candidates: [{ id: "worm", x: 0, y: 0.4, z: 0 }, { id: "wide", x: 6, y: 0.4, z: -4 }] }),
  });
  assert.ok(run.samples.every((s) => s.shot.targetId !== SITE_ID));
});

test("reduced motion keeps the static framing contract with a site in the pool", () => {
  const planner = createShotPlanner({ seed: D.seed });
  const shot = planner.plan({
    t: 0,
    aspect: 9 / 16,
    motion: MOTION.REDUCED,
    pose: null,
    candidates: [{ id: "worm", x: 0, y: 0.4, z: 0 }, SITE_CANDIDATE],
  });
  assert.ok(Number.isFinite(shot.azimuth) && Number.isFinite(shot.elevation));
  assert.ok(Number.isFinite(shot.target.x));
});

// ---- 13. mid-shot-drop regression (worm#192): a framed site stays framed -----
//
// The planner drops ANY target that leaves the candidate list: subject
// integrity reframes away from an unlisted target, and HOLD/FOLLOW retention
// only keeps a listed one. Marking a generation framed the instant the shot
// resolves to it would therefore pull the site out of the list mid-shot — the
// planner would reframe to another subject before the frame hint eases, and
// the camera would stay wide (the site never actually framed). The watch must
// keep a framed generation while it is the planner's ACTIVE target and exclude
// it once the shot moves on.

test("a framed generation stays a candidate while the shot resolves to it, then drops", () => {
  const w = watchWithOneChange();
  const c1 = w.candidates(ctx({ nowMs: T0 + 1500 }));
  assert.ok(c1);
  w.observeFramed(c1.id);          // the shot resolved to the site...
  w.observeShotTarget(c1.id);      // ...and is still resolving to it
  assert.ok(
    w.candidates(ctx({ nowMs: T0 + 2000 })),
    "a framed generation stays valid while the shot still resolves to it",
  );
  // The TTL window must not pull an actively-framed site mid-shot either.
  assert.ok(
    w.candidates(ctx({ nowMs: T0 + 1500 + SITE_TTL_MS + 5000 })),
    "an actively-framed site is not dropped by the TTL window mid-shot",
  );
  // The planner moves on to another subject -> the framed generation drops.
  w.observeShotTarget("worm");
  assert.equal(
    w.candidates(ctx({ nowMs: T0 + 2000 })),
    null,
    "a framed generation is excluded once the shot moves on (never habitual)",
  );
  // A null / absent target also excludes it.
  w.observeShotTarget(null);
  assert.equal(w.candidates(ctx({ nowMs: T0 + 2500 })), null);
});

test("a vanished site is skipped even while actively framed (never a fabricated hold)", () => {
  const w = watchWithOneChange();
  const c1 = w.candidates(ctx({ nowMs: T0 + 1500 }));
  assert.ok(c1);
  w.observeFramed(c1.id);
  w.observeShotTarget(c1.id);
  // Active retention must NOT keep a site whose anchor vanished mid-shot.
  assert.equal(
    w.candidates(ctx({ nowMs: T0 + 2000, site: null })),
    null,
    "a missing site is skipped even while the shot resolves to it",
  );
});

test("end-to-end: the framed site actually frames — the shot converges at its frame-hint distance", () => {
  // Wire the watch to a real planner with the renderer's feedback contract:
  // each frame, ask the watch for candidates, run the planner, feed the
  // resolved target back (observeShotTarget) and mark framed (observeFramed).
  // Without active-target retention the site leaves the pool the instant it is
  // marked framed and the planner reframes away before the hint eases; with
  // it, a site shot converges on the site at the frame-hint distance.
  const w = watchWithOneChange();
  const planner = createShotPlanner({ seed: 121 });
  const sitePos = { x: SITE_CANDIDATE.x, y: SITE_CANDIDATE.y, z: SITE_CANDIDATE.z };
  const wantDist = SITE_CANDIDATE.frame.dist;
  let lastPose = null;
  let siteShotSeen = false;
  let bestDistErr = Infinity;
  let rev = 2;
  const hz = 30;
  for (let k = 0; k <= 900 * hz; k++) {
    const tSec = k / hz;
    const nowMs = T0 + 1000 + tSec * 1000;
    if (k > 0 && k % (10 * hz) === 0) {   // the flagship keeps confirming
      rev += 1;
      w.observePose(pose({ outcomes: ["a", "b", "c", "e" + rev], revision: rev }), nowMs);
    }
    const cands = [{ id: "worm", x: 0, y: 0.4, z: 0 }, { id: "wide", x: 6, y: 0.4, z: -4 }];
    const sc = w.candidates(ctx({ theme: "CYBER", sandbox: false, nowMs, site: sitePos }));
    if (sc) cands.push(sc);
    const shot = planner.plan({
      t: tSec, aspect: 16 / 9, motion: MOTION.FULL, pose: lastPose, candidates: cands,
    });
    lastPose = poseOf(shot);
    w.observeShotTarget(shot.targetId);            // renderer feedback (read-only)
    if (shot.targetId === SITE_ID) w.observeFramed(SITE_ID);
    if (shot.targetId === SITE_ID) {
      siteShotSeen = true;
      const err = Math.abs(shot.distance - wantDist);
      if (err < bestDistErr) bestDistErr = err;
    }
  }
  assert.ok(siteShotSeen, "the planner resolves a selection to the loaded site");
  assert.ok(
    bestDistErr < 2.5,
    `the site shot converges on its frame-hint distance (err ${bestDistErr.toFixed(2)})`,
  );
});
