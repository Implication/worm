import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { runCycleTrial, runLoopParity, runFixedTrial, checkFixedEntry } from '../scripts/perf-baseline.mjs';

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
