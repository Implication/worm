// Neural pilot: generated 12->16->3 autopilot net (client half of the worm#64
// single-source-of-truth pipeline) + embedded WASM director + CSP fallback.
//
// worm#64: the pilot ALWAYS runs `runPilotStep`'s JS net over the weights in
// `./autopilot-weights.js` — the same trained tensors `src/weights.rs` ships
// server-side (one `train/build_autopilot_brain.py --train` run generates
// both; ui/test/autopilot.test.mjs asserts value parity + selftest parity).
// The embedded WASM (wasm-binary.js) keeps serving the legacy environment
// director's `_start` path only; its stale 8-dim `step_worm` export is dead.
// The arithmetic below is f32-faithful (Math.fround per op, matching
// src/brains.rs::step's f32 accumulation order) so client and server produce
// bit-identical actions for identical inputs.
import { WASM_BYTES } from './wasm-binary.js';
import { AUTO_W1, AUTO_B1, AUTO_W2, AUTO_B2, AUTO_INPUT, AUTO_HIDDEN } from './autopilot-weights.js';
import { SPEEDS, THEMES, WALLS, OBSTACLES, FOODS } from './data.js';

let compiledMod = null;
let pilotInstance = null;
let wasmBlocked = false;
let fallbackW = null;

// f32 views of the generated tensors (the JS literals are f64 decimal
// expansions; Math.fround reproduces the f32 rounding src/weights.rs gets
// from the compiler, so both sides run the identical weight values).
const AW1 = AUTO_W1.map(Math.fround);
const AB1 = AUTO_B1.map(Math.fround);
const AW2 = AUTO_W2.map(Math.fround);
const AB2 = AUTO_B2.map(Math.fround);

function softmax(arr) {
  const m = Math.max(...arr);
  const ex = arr.map(v => Math.exp(v - m));
  const s = ex.reduce((a, b) => a + b, 0) || 1;
  return ex.map(v => v / s);
}

// Parse all 8 float32 weight tensors from WASM_BYTES Data Section (only if CSP blocks WebAssembly.compile).
// worm#64 note: segs[0..3] (the legacy 8-dim pilot tensors) are parsed for
// parity/debug and for train/harvest_corpus.mjs's legacy benchmark policy —
// the live pilot no longer consumes them (it runs the generated net above).
function extractWeights(bytes) {
  let pos = 8;
  const uleb = () => { let r = 0, sh = 0; while (true) { const b = bytes[pos++]; r |= (b & 0x7f) << sh; if (!(b & 0x80)) return r; sh += 7; } };
  const sleb = () => { let r = 0, sh = 0, b; do { b = bytes[pos++]; r |= (b & 0x7f) << sh; sh += 7; } while (b & 0x80); return r; };
  const segs = [];
  while (pos < bytes.length) {
    const id = bytes[pos++], len = uleb(), end = pos + len;
    if (id === 11) {
      const cnt = uleb();
      for (let i = 0; i < cnt; i++) {
        pos++; pos++; sleb(); pos++;
        const dl = uleb();
        segs.push(bytes.slice(pos, pos + dl));
        pos += dl;
      }
    }
    pos = end;
  }
  const f32 = (s, n) => new Float32Array(s.buffer, s.byteOffset, n);
  return {
    WW1: f32(segs[0], 12 * 8), Wb1: f32(segs[1], 12),
    WW2: f32(segs[2], 3 * 12), Wb2: f32(segs[3], 3),
    EW1: f32(segs[4], 16 * 128), Eb1: f32(segs[5], 16),
    EW2: f32(segs[6], 14 * 16), Eb2: f32(segs[7], 14),
  };
}

async function initWasm() {
  try {
    compiledMod = await WebAssembly.compile(WASM_BYTES);
    pilotInstance = await WebAssembly.instantiate(compiledMod, {
      wasi_snapshot_preview1: {
        fd_read: () => 0, fd_write: () => 0, clock_time_get: () => 0, proc_exit: () => {}
      }
    });
  } catch (e) {
    // Legacy environment director (_start WASM path blocked) — runWasiDirector
    // falls back to its JS mirror on the extracted Data Section weights.
    // worm#64: the autopilot is unaffected either way (it runs the generated
    // JS net unconditionally, WASM or not).
    wasmBlocked = true;
    fallbackW = extractWeights(WASM_BYTES);
    const pill = document.getElementById("engine-pill");
    pill.className = "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30";
    pill.innerHTML = '<span class="w-2 h-2 rounded-full bg-amber-400"></span><span>JS Mirror (CSP)</span>';
  }
}

// Real-time Neural Pilot call (every game tick!).
// worm#64: 12->16->3 over the generated autopilot weights (AW*/AB* above),
// f32-faithful: every multiply/add rounds to f32 in the same accumulation
// order as src/brains.rs::step, and inputs are f32-rounded first, so client
// and server derive bit-identical actions from identical sensor vectors.
// The embedded WASM's stale 8-dim `step_worm` export is no longer called —
// the legacy tensors it ran (extractWeights segs[0..3]) survive only for
// train/harvest_corpus.mjs's before/after benchmark policy.
function runPilotStep(sensors) {
  const h = new Float32Array(AUTO_HIDDEN);
  for (let j = 0; j < AUTO_HIDDEN; j++) {
    let a = AB1[j];
    for (let i = 0; i < AUTO_INPUT; i++) {
      a = Math.fround(a + Math.fround(AW1[j * AUTO_INPUT + i] * Math.fround(sensors[i])));
    }
    h[j] = a > 0 ? a : 0;
  }
  const y = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let a = AB2[k];
    for (let j = 0; j < AUTO_HIDDEN; j++) {
      a = Math.fround(a + Math.fround(AW2[k * AUTO_HIDDEN + j] * h[j]));
    }
    y[k] = a;
  }
  let best = 0;
  if (y[1] > y[best]) best = 1;
  if (y[2] > y[best]) best = 2;
  return { action: best, probs: softmax(y) };
}

// Classic 8->12->3 snake brain (original embedded WASM weights): commits to
// clean straight runs without the 12-dim v2 brain's diagonal zigzagging.
// Consumes the shared 12-dim sensor vector by projecting lethal danger [0..2]
// + food heading [6..9] + turbo flag into the classic 8-input layout.
let classicW = null;
function runClassicPilotStep(sensors12, isTurbo = false) {
  if (!classicW) {
    const w = extractWeights(WASM_BYTES);
    classicW = { WW1: w.WW1, Wb1: w.Wb1, WW2: w.WW2, Wb2: w.Wb2 };
  }
  const s8 = [
    sensors12[0], sensors12[1], sensors12[2],
    sensors12[6], sensors12[7], sensors12[8], sensors12[9],
    isTurbo ? 1.0 : 0.0,
  ];
  const h = new Float32Array(12);
  for (let j = 0; j < 12; j++) {
    let a = classicW.Wb1[j];
    for (let i = 0; i < 8; i++) a += classicW.WW1[j * 8 + i] * s8[i];
    h[j] = a > 0 ? a : 0;
  }
  const y = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let a = classicW.Wb2[k];
    for (let j = 0; j < 12; j++) a += classicW.WW2[k * 12 + j] * h[j];
    y[k] = a;
  }
  let best = 0;
  if (y[1] > y[best]) best = 1;
  if (y[2] > y[best]) best = 2;
  return { action: best, probs: softmax(y) };
}

// WASI CLI Environment Director call (_start via fd_read -> fd_write)
async function runWasiDirector(text, allowIo) {
  const syscalls = [];
  if (!wasmBlocked && compiledMod) {
    const stdinBytes = new TextEncoder().encode(text);
    let stdinOff = 0;
    const outChunks = [];
    let memRef = null;
    class WasiExit extends Error {}

    const inst = await WebAssembly.instantiate(compiledMod, {
      wasi_snapshot_preview1: {
        fd_read(fd, iovsPtr, iovsLen, nreadPtr) {
          if (!allowIo) {
            syscalls.push({ fn: "fd_read", ok: false });
            if (memRef) new DataView(memRef.buffer).setUint32(nreadPtr, 0, true);
            return 2;
          }
          const dv = new DataView(memRef.buffer), u8 = new Uint8Array(memRef.buffer);
          let tot = 0;
          for (let i = 0; i < iovsLen; i++) {
            const p = dv.getUint32(iovsPtr + i * 8, true), l = dv.getUint32(iovsPtr + i * 8 + 4, true);
            const n = Math.min(l, stdinBytes.length - stdinOff);
            if (n > 0) { u8.set(stdinBytes.subarray(stdinOff, stdinOff + n), p); stdinOff += n; tot += n; }
          }
          dv.setUint32(nreadPtr, tot, true);
          syscalls.push({ fn: "fd_read", ok: true });
          return 0;
        },
        fd_write(fd, iovsPtr, iovsLen, nwPtr) {
          if (!allowIo) {
            syscalls.push({ fn: "fd_write", ok: false });
            if (memRef) new DataView(memRef.buffer).setUint32(nwPtr, 0, true);
            return 2;
          }
          const dv = new DataView(memRef.buffer), u8 = new Uint8Array(memRef.buffer);
          let tot = 0;
          for (let i = 0; i < iovsLen; i++) {
            const p = dv.getUint32(iovsPtr + i * 8, true), l = dv.getUint32(iovsPtr + i * 8 + 4, true);
            outChunks.push(u8.slice(p, p + l));
            tot += l;
          }
          dv.setUint32(nwPtr, tot, true);
          syscalls.push({ fn: "fd_write", ok: true });
          return 0;
        },
        clock_time_get(id, prec, outPtr) {
          new DataView(memRef.buffer).setBigUint64(outPtr, BigInt(Math.round(performance.now() * 1e6)), true);
          syscalls.push({ fn: "clock_time_get", ok: true });
          return 0;
        },
        proc_exit() { syscalls.push({ fn: "proc_exit", ok: true }); throw new WasiExit(); }
      }
    });
    // instantiate() resolves to {module, instance} per spec; accept a
    // runtime that hands back the instance directly.
    const wasmInstance = /** @type {WebAssembly.Instance} */ (inst.instance ?? inst);
    const wasmExports = /** @type {{ memory: WebAssembly.Memory, _start: () => void }} */ (wasmInstance.exports);
    memRef = wasmExports.memory;
    try { wasmExports._start(); } catch (e) { if (!(e instanceof WasiExit)) throw e; }

    const dv = new DataView(memRef.buffer);
    const elapsedNs = Number(dv.getBigUint64(0x0038, true));
    const dec = new TextDecoder();
    const stdoutText = outChunks.map(c => dec.decode(c)).join("").trim();
    let parsed = null;
    try { parsed = JSON.parse(stdoutText); } catch (e) {}
    return { parsed, stdoutText, elapsedNs, syscalls };
  }

  // Fallback mirror
  const t0 = performance.now();
  syscalls.push({ fn: "fd_read", ok: allowIo }, { fn: "clock_time_get", ok: true });
  const { EW1, Eb1, EW2, Eb2 } = fallbackW;
  const data = allowIo ? new TextEncoder().encode(text) : new Uint8Array(0);
  const x = new Float32Array(128);
  let h = 2166136261 >>> 0, inW = false;
  for (let i = 0; i < data.length; i++) {
    let b = data[i]; if (b >= 65 && b <= 90) b += 32;
    if ((b >= 97 && b <= 122) || (b >= 48 && b <= 57)) {
      if (!inW) { h = 2166136261 >>> 0; inW = true; }
      h = Math.imul(h ^ b, 16777619) >>> 0;
    } else if (inW) { x[h & 127] += 1; inW = false; }
  }
  if (inW) x[h & 127] += 1;
  let ss = 0; for (let i = 0; i < 128; i++) ss += x[i] * x[i];
  const inv = 1 / Math.sqrt(ss + 1e-6);
  for (let i = 0; i < 128; i++) x[i] *= inv;
  const hid = new Float32Array(16);
  for (let j = 0; j < 16; j++) {
    let a = Eb1[j]; for (let i = 0; i < 128; i++) a += EW1[j * 128 + i] * x[i];
    hid[j] = a > 0 ? a : 0;
  }
  const y = new Float32Array(14);
  for (let k = 0; k < 14; k++) {
    let a = Eb2[k]; for (let j = 0; j < 16; j++) a += EW2[k * 16 + j] * hid[j];
    y[k] = a;
  }
  const argmax = (s, n) => { let b = 0; for (let i = 1; i < n; i++) if (y[s + i] > y[s + b]) b = i; return b; };
  const parsed = allowIo ? {
    speed: SPEEDS[argmax(0, 3)], theme: THEMES[argmax(3, 4)],
    walls: WALLS[argmax(7, 2)], obstacles: OBSTACLES[argmax(9, 2)], food: FOODS[argmax(11, 3)]
  } : null;
  syscalls.push({ fn: "clock_time_get", ok: true }, { fn: "fd_write", ok: allowIo }, { fn: "proc_exit", ok: true });
  const stdoutText = parsed ? JSON.stringify(parsed) : "";
  return { parsed, stdoutText, elapsedNs: Math.round((performance.now() - t0) * 1e6), syscalls };
}

export { softmax, extractWeights, initWasm, runPilotStep, runClassicPilotStep, runWasiDirector };
