import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import {
  runCycleTrial, runLoopParity, runFixedTrial, checkFixedEntry,
  checkRafEntry,
  FIXED_RENDER_P95_CEILING_MS, ROAM_SIM_P95_CEILING_MS,
  RAF_WORK_P95_CEILING_MS, RAF_PACING_P95_CEILING_MS, RAF_PACING_DRIFT_MAX_MS,
} from '../scripts/perf-baseline.mjs';

function browserStub({ mode = '3d', ready = true, census = true, info = true, chunkAt = () => 121 } = {}) {
  const contexts = [];
  const browser = {
    async newContext() {
      let now = 0;
      let ticks = 0;
      let theme = 'CYBER';
      let sandbox = false;
      let nextRaf = 0;
      const pending = new Map();
      const realm = vm.createContext({
        performance: { now: () => now++ },
        Math: Object.create(Math),
        setTimeout: (fn) => fn(),
        CSSTransition: class {},
        document: {
          getElementById: () => ({ classList: { contains: () => true } }),
          getAnimations: () => [],
          fonts: { ready: Promise.resolve() },
        },
        requestAnimationFrame: (fn) => { pending.set(++nextRaf, fn); return nextRaf; },
        cancelAnimationFrame: (id) => pending.delete(id),
        __serverWorld: () => ({}),
        __perfQuiesceDreams: () => ({ quiesced: true, had: true }),
        __stepWorm: () => { ticks++; },
        __voxelStep: () => {},
        __voxelDebug: () => ({ mode, ready, theme, fps: 60, weather: 'CLEAR', score: 0 }),
        __sandboxState: () => ({ on: sandbox, head: { x: ticks, y: 0 }, sandbox: { chunks: { loaded: chunkAt(ticks), generated: ticks, evicted: ticks, redecoded: ticks } } }),
        __sceneCensus: () => census ? { objects: 100, meshes: 50, instanced: 2, points: 0, lines: 0, sprites: 0 } : null,
        __perfStats: () => info ? { calls: 10, triangles: 100, geometries: 5, textures: 2, programs: 1 } : null,
      });
      realm.window = realm;
      const evaluate = async (fn, arg) => {
        if (typeof fn === 'string') return vm.runInContext(fn, realm);
        realm.arg = arg;
        return vm.runInContext(`(${fn.toString()})(arg)`, realm);
      };
      const page = {
        on() {},
        async goto() { vm.runInContext('requestAnimationFrame(function loop() { requestAnimationFrame(loop); });', realm); },
        async waitForFunction() {},
        async fill() {},
        async click(selector) {
          const match = /data-val="([A-Z]+)"/.exec(selector);
          if (selector.includes('data-attr="theme"')) theme = match[1];
          if (selector === '#btn-sandbox') sandbox = !sandbox;
        },
        evaluate,
        setDefaultTimeout() {},
        async waitForTimeout(ms) {
          const end = now + ms;
          while (now < end) {
            now += 250;
            const callbacks = [...pending.values()];
            pending.clear();
            for (const fn of callbacks) fn(now);
          }
        },
      };
      const context = { route() {}, addInitScript: (src) => evaluate(src), newPage: async () => page, close: async () => {} };
      contexts.push(context);
      return context;
    },
  };
  return browser;
}

const opts = { baseUrl: 'http://test.invalid', perturbDelayMs: 0, perturbRetainedPool: false };
const gpu = () => ({ value: { swiftshader: true } });

test('cycle lane rejects the 2D fallback in every phase', async () => {
  const result = await runCycleTrial(browserStub({ mode: '2d', ready: false, census: false, info: false }), opts, 1, gpu(), null);
  assert.equal(result.phases.length, 7);
  assert.ok(result.failures.filter(f => /renderer contract/.test(f)).length >= 7, JSON.stringify(result.failures));
});

test('cycle lane rejects missing 3D resource counters', async () => {
  const result = await runCycleTrial(browserStub({ info: false }), opts, 1, gpu(), null);
  assert.ok(result.failures.some(f => /renderer contract/.test(f)), JSON.stringify(result.failures));
});

test('cycle lane accepts valid 3D phase probes', async () => {
  const result = await runCycleTrial(browserStub(), opts, 1, gpu(), null);
  assert.deepEqual(result.failures, []);
  assert.equal(result.phases.length, 7);
});

test('loop parity measures unclamped rates in full, counter and unwrapped modes', async () => {
  const result = await runLoopParity(browserStub(), opts, gpu());
  for (const mode of ['full', 'counter', 'bare']) {
    const run = result.runs[mode];
    assert.deepEqual(run.failures, []);
    assert.ok(run.frames > 0, `${mode}: no frame count`);
    assert.ok(run.rate > 3 && run.rate < 5, `${mode}: expected ~4 fps, got ${run.rate}`);
    assert.ok(run.endedAt > run.startedAt, `${mode}: missing measurement window`);
  }
});

test('loop parity rejects the 2D fallback in all three controls', async () => {
  const result = await runLoopParity(browserStub({ mode: '2d', ready: false, census: false, info: false }), opts, gpu());
  for (const run of Object.values(result.runs)) {
    assert.ok(run.failures.some(f => /renderer contract/.test(f)), `${run.mode}: fallback passed`);
  }
});

async function roam(chunkAt = () => 121) {
  return runFixedTrial(browserStub({ chunkAt }), { name: 'roam-cyber', kind: 'roam', mode: 'sandbox', theme: 'CYBER', weather: 'CLEAR' }, { ...opts, roamTicks: 400 }, 1, gpu());
}

test('roam captures the last tick and excludes warmup from churn totals', async () => {
  const entry = await roam();
  assert.equal(entry.sampled.chunkStart.generated, 0);
  assert.equal(entry.sampled.chunkFinal.generated, 400);
  assert.equal(entry.sampled.chunkSamples.at(-1).i, 399);
  assert.equal(entry.sampled.chunkPeakLoaded, 121);
  assert.deepEqual(checkFixedEntry(entry, []), []);
});

test('chunk bound catches a transient peak between periodic samples', async () => {
  const entry = await roam(tick => tick === 25 ? 200 : 121);
  const failures = checkFixedEntry(entry, []);
  assert.ok(failures.some(f => /loaded 200 > bound 169/.test(f)), JSON.stringify(failures));
});

test('chunk bound catches growth confined to the last tick', async () => {
  const entry = await roam(tick => tick === 400 ? 500 : 121);
  const failures = checkFixedEntry(entry, []);
  assert.ok(failures.some(f => /loaded 500 > bound 169/.test(f)), JSON.stringify(failures));
});

// ---- worm#369: provenance-header contract + host-drift gate -------------------
//
// The ceiling header block in scripts/perf-baseline.mjs is the single source
// of truth for every derived bound: each constant must equal the documented
// worst-case × safety factor rounded up, and the host-drift window must equal
// ceiling × factor rounded up. A constant edited without its header line (or
// vice versa) fails here — the numbers can never silently diverge.

const HARNESS_SRC = readFileSync(new URL('../scripts/perf-baseline.mjs', import.meta.url), 'utf8');

// Header derivation lines look like:
//   //   real-rAF pacing p95:   worst 333.28 ms (raf-roam-cyber)    ×1.25 → 425 ms
const DERIVATION_RE = /\/\/\s+(fixed\/roam render|roam sim|real-rAF work|real-rAF pacing) p95:\s+worst\s+([\d.]+)\s+ms\s+\(([^)]+)\)\s+×([\d.]+)\s+→\s*(\d+)\s*ms/g;
const roundUp25 = (v) => Math.ceil(v / 25) * 25;

function headerDerivations() {
  const out = {};
  for (const m of HARNESS_SRC.matchAll(DERIVATION_RE)) {
    out[m[1]] = { worst: Number(m[2]), source: m[3], factor: Number(m[4]), ceiling: Number(m[5]) };
  }
  return out;
}

test('ceiling constants match the provenance-header derivation (single source of truth)', () => {
  const d = headerDerivations();
  assert.ok(d['fixed/roam render'] && d['roam sim'] && d['real-rAF work'] && d['real-rAF pacing'],
    `missing derivation lines in header: ${JSON.stringify(Object.keys(d))}`);
  assert.equal(roundUp25(d['fixed/roam render'].worst * d['fixed/roam render'].factor), FIXED_RENDER_P95_CEILING_MS);
  assert.equal(roundUp25(d['roam sim'].worst * d['roam sim'].factor), ROAM_SIM_P95_CEILING_MS);
  assert.equal(roundUp25(d['real-rAF work'].worst * d['real-rAF work'].factor), RAF_WORK_P95_CEILING_MS);
  assert.equal(roundUp25(d['real-rAF pacing'].worst * d['real-rAF pacing'].factor), RAF_PACING_P95_CEILING_MS);
  // The header's own arrow values must equal the constants too (both sides pinned).
  assert.equal(d['fixed/roam render'].ceiling, FIXED_RENDER_P95_CEILING_MS);
  assert.equal(d['roam sim'].ceiling, ROAM_SIM_P95_CEILING_MS);
  assert.equal(d['real-rAF work'].ceiling, RAF_WORK_P95_CEILING_MS);
  assert.equal(d['real-rAF pacing'].ceiling, RAF_PACING_P95_CEILING_MS);
});

test('host-drift window is derived from the pacing ceiling (worm#369)', () => {
  const m = /host-drift window: pacing p95 ≤ (\d+) ms \(ceiling × ([\d.]+)/.exec(HARNESS_SRC);
  assert.ok(m, 'drift-window derivation line missing from the provenance header');
  assert.equal(Number(m[1]), RAF_PACING_DRIFT_MAX_MS);
  assert.equal(roundUp25(RAF_PACING_P95_CEILING_MS * Number(m[2])), RAF_PACING_DRIFT_MAX_MS);
  assert.ok(RAF_PACING_DRIFT_MAX_MS > RAF_PACING_P95_CEILING_MS, 'drift window must sit above the pacing ceiling');
});

// Synthetic real-rAF trial entry (checkRafEntry consumes summaries + probes;
// no browser needed — the gate logic is pure, same discipline as perf-stats).
function rafEntry({ pacingP95, workP95 }) {
  return {
    name: 'raf-roam-cyber', kind: 'raf', theme: 'CYBER', mode: 'sandbox',
    weather: 'CLEAR', seed: 1337, trial: 1, windowMs: 15000,
    failures: [], errors: [], consoleErrors: [],
    raf: { frames: 64, workMs: new Array(64).fill(3) },
    workMsSummary: { n: 64, dropped: 0, min: 1, max: 17, mean: 3, median: 3, p95: workP95, spread: 16 },
    pacingMsSummary: { n: 63, dropped: 0, min: 16, max: 950, mean: 200, median: 180, p95: pacingP95, spread: 934 },
    probe: {
      mode: '3d', ready: true,
      census: { objects: 100, meshes: 50, instanced: 2, points: 0, lines: 0, sprites: 0 },
      info: { calls: 10, triangles: 100, geometries: 5, textures: 2, programs: 1 },
    },
  };
}

test('raf lane: pacing under the ceiling passes clean (no drift annotation)', () => {
  const entry = rafEntry({ pacingP95: 300, workP95: 15 });
  const warnings = [];
  const failures = checkRafEntry(entry, warnings);
  assert.deepEqual(failures, []);
  assert.deepEqual(warnings, []);
  assert.equal(entry.pacingDrift, undefined);
});

test('raf lane: in-window pacing breach with healthy work classifies as host drift (worm#369)', () => {
  const entry = rafEntry({ pacingP95: 465.77, workP95: 16.94 });
  const warnings = [];
  const failures = checkRafEntry(entry, warnings);
  assert.deepEqual(failures, []);
  assert.ok(warnings.some(w => /host-drift classification/.test(w)), JSON.stringify(warnings));
  assert.equal(entry.pacingDrift.p95, 465.77);
  assert.equal(entry.pacingDrift.ceiling, RAF_PACING_P95_CEILING_MS);
  assert.equal(entry.pacingDrift.windowMax, RAF_PACING_DRIFT_MAX_MS);
  assert.equal(entry.pacingDrift.workP95, 16.94);
  assert.equal(entry.pacingDrift.workCeiling, RAF_WORK_P95_CEILING_MS);
});

test('raf lane: drift window boundary is inclusive (p95 == window still drift-classified)', () => {
  const entry = rafEntry({ pacingP95: RAF_PACING_DRIFT_MAX_MS, workP95: 15 });
  const warnings = [];
  const failures = checkRafEntry(entry, warnings);
  assert.deepEqual(failures, []);
  assert.ok(entry.pacingDrift, 'boundary pacing breach must classify as drift');
  assert.ok(warnings.some(w => /host-drift classification/.test(w)));
});

test('raf lane: pacing breach beyond the drift window hard-fails even with healthy work', () => {
  const entry = rafEntry({ pacingP95: RAF_PACING_DRIFT_MAX_MS + 1, workP95: 15 });
  const warnings = [];
  const failures = checkRafEntry(entry, warnings);
  assert.ok(failures.some(f => /p95 .* > ceiling 425 ms/.test(f)), JSON.stringify(failures));
  assert.equal(entry.pacingDrift, undefined);
  assert.deepEqual(warnings, []);
});

test('raf lane: pacing breach with unhealthy work hard-fails (gate never swallows a work regression)', () => {
  const entry = rafEntry({ pacingP95: 465.77, workP95: 60 });
  const failures = checkRafEntry(entry, []);
  assert.ok(failures.some(f => /p95 60 ms > ceiling 50 ms/.test(f)), JSON.stringify(failures));
  assert.ok(failures.some(f => /p95 465\.77 ms > ceiling 425 ms/.test(f)), JSON.stringify(failures));
  assert.equal(entry.pacingDrift, undefined);
});

test('raf lane: proof mode disables the drift gate (perturbation controls must exit non-zero)', () => {
  const entry = rafEntry({ pacingP95: 465.77, workP95: 16.94 });
  const failures = checkRafEntry(entry, [], { proofMode: true });
  assert.ok(failures.some(f => /p95 465\.77 ms > ceiling 425 ms/.test(f)), JSON.stringify(failures));
  assert.equal(entry.pacingDrift, undefined);
});

test('raf lane: missing pacing samples fail closed (never drift-classified)', () => {
  const entry = rafEntry({ pacingP95: null, workP95: 15 });
  const failures = checkRafEntry(entry, []);
  assert.ok(failures.some(f => /no finite p95 samples/.test(f)), JSON.stringify(failures));
  assert.equal(entry.pacingDrift, undefined);
});
