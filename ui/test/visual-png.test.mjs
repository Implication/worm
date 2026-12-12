#!/usr/bin/env node
// worm#128: unit tests for the dependency-free PNG module used by the visual
// smoke harness (scripts/visual-png.mjs). The decoder backs the blank-canvas
// contract and the run-to-run noise numbers — a silently wrong decode would
// corrupt both, so the round trip, the unfilter paths and the loud-failure
// paths are all pinned here. Runs under `npm test` (node --test), no browser.

import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync, crc32 } from "node:zlib";
import { decodePNG, encodePNG, pngStats, pngDiff } from "../scripts/visual-png.mjs";

function rgba(w, h, fn) {
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = fn(x, y);
      const i = (y * w + x) * 4;
      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
    }
  }
  return buf;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test("encodePNG → decodePNG round-trips exact pixels", () => {
  const w = 7, h = 5;
  const src = rgba(w, h, (x, y) => [(x * 37) & 255, (y * 91) & 255, ((x + y) * 13) & 255, 255]);
  const img = decodePNG(encodePNG(w, h, src));
  assert.equal(img.width, w);
  assert.equal(img.height, h);
  assert.deepEqual(Buffer.from(img.data), src);
});

test("decodePNG reconstructs Sub/Up/Average/Paeth-filtered scanlines", () => {
  // Hand-build a 4x4 RGBA PNG whose scanlines use filters 1..4 (Sub, Up,
  // Average, Paeth) over a known image, then verify exact reconstruction.
  const w = 4, h = 4;
  const orig = rgba(w, h, (x, y) => [10 + x * 17, 20 + y * 29, 30 + (x + y) * 7, 255]);
  const stride = w * 4;
  const raw = Buffer.alloc(h * (stride + 1));
  const prev = (y) => (y === 0 ? Buffer.alloc(stride) : orig.subarray((y - 1) * stride, y * stride));
  const cur = (y) => orig.subarray(y * stride, (y + 1) * stride);
  for (let y = 0; y < h; y++) {
    const rowBase = y * (stride + 1);
    const filter = (y % 4) + 1; // rows cycle Sub, Up, Average, Paeth
    raw[rowBase] = filter;
    const up = prev(y);
    const row = cur(y);
    for (let x = 0; x < stride; x++) {
      const v = row[x];
      const a = x >= 4 ? row[x - 4] : 0; // left
      const b = up[x];                    // up
      const c = x >= 4 ? up[x - 4] : 0;   // upper-left
      let pred;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = Math.floor((a + b) / 2);
      else {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw[rowBase + 1 + x] = (v - pred) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const png = Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const img = decodePNG(png);
  assert.deepEqual(Buffer.from(img.data), orig);
});

test("pngStats flags a single-color (blank) capture", () => {
  const blank = rgba(64, 64, () => [9, 13, 26, 255]);
  const stats = pngStats(decodePNG(encodePNG(64, 64, blank)));
  assert.equal(stats.uniqueColors, 1);
  assert.equal(stats.topColorFraction, 1);
  assert.ok(stats.meanLuma > 0);
});

test("pngStats counts distinct colors in a rendered-looking image", () => {
  const img = rgba(64, 64, (x, y) => [(x * 4) & 255, (y * 4) & 255, 128, 255]);
  const stats = pngStats(decodePNG(encodePNG(64, 64, img)));
  assert.ok(stats.uniqueColors > 100, `expected many colors, got ${stats.uniqueColors}`);
  assert.ok(stats.topColorFraction < 0.1);
});

test("pngDiff reports identical images and quantifies deltas", () => {
  const a = decodePNG(encodePNG(8, 8, rgba(8, 8, (x) => [x * 10, 0, 0, 255])));
  const b = decodePNG(encodePNG(8, 8, rgba(8, 8, (x) => [x * 10, 0, 0, 255])));
  const same = pngDiff(a, b);
  assert.ok(same.identical);
  assert.equal(same.differingPct, 0);
  assert.equal(same.maxDelta, 0);

  // One pixel off by 40 in red.
  const cBuf = rgba(8, 8, (x, y) => [x === 0 && y === 0 ? 40 : x * 10, 0, 0, 255]);
  const c = decodePNG(encodePNG(8, 8, cBuf));
  const d = pngDiff(a, c);
  assert.equal(d.identical, false);
  assert.equal(d.differingPixels, 1);
  assert.equal(d.maxDelta, 40);
  // Tolerance counts sub-threshold noise as equal.
  const withTol = pngDiff(a, c, { tolerance: 50 });
  assert.ok(withTol.identical);
});

test("pngDiff rejects mismatched sizes loudly", () => {
  const a = decodePNG(encodePNG(4, 4, rgba(4, 4, () => [0, 0, 0, 255])));
  const b = decodePNG(encodePNG(5, 4, rgba(5, 4, () => [0, 0, 0, 255])));
  assert.throws(() => pngDiff(a, b), /size mismatch/);
});

test("decodePNG rejects corrupt/unsupported input loudly", () => {
  assert.throws(() => decodePNG(Buffer.from("not a png at all!!")), /bad signature/);
  // Valid signature + partial IHDR chunk → truncated/CRC error.
  const truncated = Buffer.concat([PNG_SIGNATURE, Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])]);
  assert.throws(() => decodePNG(truncated), /truncated|CRC/);
  // Interlaced flag must be refused (decoder does not implement interlacing).
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[12] = 1; // interlace = 1
  const interlaced = Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.alloc(3 * 3))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  assert.throws(() => decodePNG(interlaced), /interlaced/);
});

test("encodePNG rejects wrong pixel-buffer sizes", () => {
  assert.throws(() => encodePNG(4, 4, Buffer.alloc(10)), /pixel buffer/);
});