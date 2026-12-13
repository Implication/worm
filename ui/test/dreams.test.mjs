// Dream-scheduler tests (worm#67): seeded determinism, rare-but-guaranteed
// timeline, clean fire→hold→resolve lifecycle, reactive pull-forward lanes,
// and cross-registry validation (weather/audio/mood keys must exist in the
// registries the wiring reads). Pure modules ⇒ node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { DREAM_REGISTRY, DREAM_MOODS, WEATHER_REGISTRY, MOODS } from "../src/data.js";
import { SYNTH_PROFILES } from "../src/audio-profiles.js";
import { createDreamScheduler } from "../src/dreams.js";

const DEATH_KEYS = ["glitch", "pluckDown", "rumble", "bellDown", "warmDown", "sub"];

test("registry holds the four dream events from the issue, ~90s each", () => {
  const ids = Object.keys(DREAM_REGISTRY);
  assert.deepEqual(ids.sort(), ["BLOSSOM_MIGRATION", "GLITCH_ECLIPSE", "NEON_BLACKOUT", "SOLAR_FLARE"].sort());
  const labels = ids.map((id) => DREAM_REGISTRY[id].label);
  for (const name of ["Solar Flare", "Neon Blackout", "Blossom Migration", "Glitch Eclipse"]) {
    assert.ok(labels.includes(name), `missing dream ${name}`);
  }
  for (const id of ids) {
    const d = DREAM_REGISTRY[id];
    assert.equal(d.id, id);
    assert.ok(d.durationMs >= 60000 && d.durationMs <= 120000, `${id} duration ${d.durationMs} not ~90s`);
    assert.ok(d.blurb.length > 10, `${id} needs a blurb`);
  }
});

test("cross-registry validation: every morph descriptor key resolves", () => {
  const refMood = MOODS.INFERNO; // any existing mood: dreams ride the same blend shape
  const moodKeys = Object.keys(refMood.palette).sort();
  const atmKeys = Object.keys(refMood.atmosphere).sort();
  for (const [id, d] of Object.entries(DREAM_REGISTRY)) {
    // weather keys must exist — reactive.js/wiring indexes WEATHER_REGISTRY by them
    assert.ok(WEATHER_REGISTRY[d.weather], `${id}: weather ${d.weather} missing from WEATHER_REGISTRY`);
    // audio synth + death keys must exist — playRig/makeSynth index by them
    assert.ok(SYNTH_PROFILES[d.audio.synth], `${id}: synth ${d.audio.synth} missing from SYNTH_PROFILES`);
    assert.ok(DEATH_KEYS.includes(d.audio.death), `${id}: death ${d.audio.death} not a known death voice`);
    assert.ok(Array.isArray(d.audio.scale) && d.audio.scale.length >= 3, `${id}: needs a scale`);
    assert.equal(typeof d.audio.base, "string", `${id}: needs a base note`);
    // mood blends ride the existing MOODS machinery — same palette/atmosphere shape
    assert.deepEqual(Object.keys(d.mood.palette).sort(), moodKeys, `${id}: palette shape drift`);
    assert.deepEqual(Object.keys(d.mood.atmosphere).sort(), atmKeys, `${id}: atmosphere shape drift`);
    // fruit behavior morph fields are sane
    assert.ok(d.fruit.spawnMul > 0, `${id}: spawnMul must be positive`);
    if (d.fruit.drift != null) assert.ok(d.fruit.drift >= 0 && d.fruit.drift < 1, `${id}: drift out of range`);
    if (d.fruit.glitch != null) assert.ok(d.fruit.glitch >= 0 && d.fruit.glitch < 1, `${id}: glitch out of range`);
    if (d.fruit.glowMul != null) assert.ok(d.fruit.glowMul > 0, `${id}: glowMul must be positive`);
  }
  // Renderer-facing view is derived 1:1 from the registry.
  assert.deepEqual(Object.keys(DREAM_MOODS).sort(), Object.keys(DREAM_REGISTRY).sort());
});

test("seeded determinism: same seed + same tick timeline ⇒ identical history", () => {
  const timeline = [];
  for (let t = 0; t <= 40 * 60 * 1000; t += 1000) timeline.push(t); // 40 min, 1s steps
  const run = (seed) => {
    const sched = createDreamScheduler({ seed });
    const history = [];
    for (const t of timeline) {
      const r = sched.tick(t);
      if (r.fired) history.push(["fired", r.fired.id, t]);
      if (r.resolved) history.push(["resolved", r.resolved.id, t]);
    }
    return history;
  };
  const a = run(42), b = run(42);
  assert.deepEqual(a, b);
  assert.ok(a.length > 4, "40 minutes should produce several sweeps");
  // Different seeds diverge (schedule params and/or event picks).
  assert.notDeepEqual(a, run(43));
});

test("timeline: first sweep rare but guaranteed; gaps respect the seeded minimum", () => {
  for (const seed of [1, 7, 99, 1234]) {
    const sched = createDreamScheduler({ seed });
    // #200 cadence: first sweep 2-5 min in, then 8-16 min between sweeps.
    assert.ok(sched.firstDelayMs >= 120000 && sched.firstDelayMs <= 300000, `firstDelay ${sched.firstDelayMs} out of 120-300s`);
    assert.ok(sched.minGapMs >= 480000 && sched.minGapMs <= 960000, `minGap ${sched.minGapMs} out of 480-960s`);
    const fires = [];
    for (let t = 0; t <= 60 * 60 * 1000; t += 5000) {
      const r = sched.tick(t);
      if (r.fired) fires.push({ t, id: r.fired.id, endsAt: t + r.fired.durationMs });
    }
    // Rare-but-guaranteed: several per hour, never a loop (measured: 4-5).
    assert.ok(fires.length >= 3, `seed ${seed}: expected several sweeps in an hour, got ${fires.length}`);
    assert.ok(fires.length <= 6, `seed ${seed}: cadence too dense — ${fires.length} sweeps/hour`);
    assert.ok(fires[0].t >= 120000, "no sweep before the 120s floor (#200)");
    for (let i = 1; i < fires.length; i++) {
      // Next sweep starts at least a full gap after the previous resolved.
      assert.ok(fires[i].t - fires[i - 1].endsAt >= sched.minGapMs - 1,
        `seed ${seed}: gap ${fires[i].t - fires[i - 1].endsAt} < minGap ${sched.minGapMs}`);
      assert.ok(DREAM_REGISTRY[fires[i].id], "fired id must be a registry event");
    }
  }
});

test("lifecycle: fires once, holds, resolves cleanly — no stacking", () => {
  const sched = createDreamScheduler({ seed: 5, firstDelayMs: 10000, minGapMs: 60000 });
  let firedId = null, resolved = null, holds = 0;
  for (let t = 0; t <= 150000; t += 1000) {
    const r = sched.tick(t);
    if (r.fired) {
      assert.equal(firedId, null, "a second sweep fired before the first resolved");
      firedId = r.fired.id;
    }
    if (firedId && !resolved) {
      if (r.active) holds++;
      if (r.resolved) resolved = r.resolved;
    }
  }
  assert.ok(firedId, "event never fired");
  assert.ok(resolved, "event never resolved");
  assert.equal(resolved.id, firedId, "resolved event differs from fired event");
  assert.ok(holds >= 80, `held for ~${holds}s of the ~90s sweep window`);
  // After resolution the scheduler is idle.
  const st = sched.state(200000);
  assert.equal(st.activeId, null);
  assert.ok(st.count >= 1);
});

test("force: fires a named event immediately, refuses while active or unknown", () => {
  const sched = createDreamScheduler({ seed: 9, firstDelayMs: 10 ** 9 }); // never auto-fires
  const r0 = sched.force(1000, "NOT_A_DREAM");
  assert.equal(r0.ok, false);
  assert.match(r0.reason, /unknown dream id/);
  const r1 = sched.force(5000, "GLITCH_ECLIPSE");
  assert.ok(r1.ok);
  assert.equal(r1.fired.id, "GLITCH_ECLIPSE");
  const r2 = sched.force(6000, "SOLAR_FLARE");
  assert.equal(r2.ok, false, "force refused while a dream is active");
  assert.match(r2.reason, /already active/);
  // Resolves on schedule, then force works again.
  let resolved = null;
  for (let t = 7000; t <= 120000; t += 1000) {
    const r = sched.tick(t);
    if (r.resolved) { resolved = r.resolved; break; }
  }
  assert.equal(resolved.id, "GLITCH_ECLIPSE");
  assert.ok(sched.force(130000, "SOLAR_FLARE").ok);
});

test("resolve: ends an active sweep early and re-baselines the timeline", () => {
  const sched = createDreamScheduler({ seed: 11, firstDelayMs: 10 ** 9, minGapMs: 60000 }); // never auto-fires
  assert.equal(sched.resolve(1000), false, "resolve on an idle scheduler is a no-op");
  const f = sched.force(2000, "SOLAR_FLARE");
  assert.ok(f.ok);
  assert.equal(sched.resolve(2500), true, "resolve should report the cleared sweep");
  const st = sched.state(2500);
  assert.equal(st.activeId, null, "sweep still active after resolve");
  assert.equal(st.nextInMs, 60000, "timeline should re-baseline a full gap after the clear");
  assert.ok(sched.force(2600, "NEON_BLACKOUT").ok, "force right after resolve was refused");
});

test("reactive score lane: new bands nudge the next sweep forward, hard-floored (#200)", () => {
  const sched = createDreamScheduler({ seed: 3, firstDelayMs: 200000, minGapMs: 200000 });
  const before = sched.state(0).nextAt;
  assert.equal(sched.notifyScore(100, 0), false, "band 0 vs band 0: no pull");
  assert.equal(sched.notifyScore(249, 0), false, "still band 0: no pull");
  assert.equal(sched.notifyScore(250, 0), true, "crossing into band 1 nudges");
  const after = sched.state(0).nextAt;
  assert.ok(after < before, "nextAt must move closer");
  assert.ok(after >= 120000, "nudge floored at 120s out (#200 rarity floor)");
  assert.equal(sched.notifyScore(260, 0), false, "same band again: no pull");
  assert.equal(sched.notifyScore(500, 0), true, "band 2 nudges again");
  assert.ok(sched.state(0).nextAt >= 120000);
  // Convergence: even a runaway score stream cannot race the sweep under the
  // floor (the pre-#200 20%-per-band / 15s lane converged to back-to-back).
  for (let band = 3; band <= 60; band++) sched.notifyScore(band * 250, 0);
  assert.ok(sched.state(0).nextAt >= 120000, "floor holds under a runaway score stream");
  // While a dream is active, score pulls are inert.
  sched.force(1000, "SOLAR_FLARE");
  assert.equal(sched.notifyScore(10000, 1000), false);
});

test("a resumed world keeps overdue promises; resuming never pulls a sweep forward (#200)", () => {
  // Case A — overdue: the scheduled moment passed while the world was away.
  // The first tick back must fire the sweep (the world keeps its promise).
  const a = createDreamScheduler({ seed: 11, firstDelayMs: 10000, minGapMs: 150000 });
  a.tick(0);                       // baseline seen
  const fired = a.tick(10000).fired;
  assert.ok(fired, "first sweep at firstDelay");
  // Away for 20 min (no ticks), then resume: nextAt (endsAt+gap) is long past.
  const resumeAt = 10000 + 90000 + 20 * 60 * 1000;
  const rA = a.tick(resumeAt);
  assert.ok(rA.resolved, "overdue dream resolved on resume");
  assert.ok(rA.fired, "overdue timeline fired on resume — promise kept");

  // Case B — away while the next sweep is still future: the seeded timeline
  // KEEPS its time. Resuming pulls nothing forward — rarity is the contract
  // (#200 removed the pre-#200 "resume + 45s breather" pull-forward lane).
  const b = createDreamScheduler({ seed: 12, firstDelayMs: 600000, minGapMs: 300000 });
  b.tick(0);
  const nextBefore = b.state(0).nextAt;
  assert.equal(nextBefore, 600000);
  const rB = b.tick(1000);          // normal tick, nothing due
  assert.equal(rB.fired, null);
  const resumeB = 1000 + 6 * 60 * 1000; // 6 min away
  const rB2 = b.tick(resumeB);
  assert.equal(rB2.fired, null, "resume must not fire a still-future sweep");
  assert.equal(b.state(resumeB).nextAt, 600000, "resume keeps the seeded timeline");
});

test("state probe exposes the timeline for HUD/probes", () => {
  const sched = createDreamScheduler({ seed: 21, firstDelayMs: 5000, minGapMs: 60000 });
  sched.tick(6000); // fires
  const st = sched.state(6000);
  assert.ok(st.activeId && DREAM_REGISTRY[st.activeId]);
  assert.equal(st.seed, 21);
  assert.ok(st.activeEndsAt > st.activeStartsAt);
  sched.tick(st.activeEndsAt + 1); // resolve
  const later = sched.state(st.activeEndsAt + 1);
  assert.equal(later.activeId, null, "resolved state is idle");
});