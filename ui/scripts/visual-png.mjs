// worm#128: minimal, dependency-free PNG encode/decode + pixel stats/diff for
// the visual smoke harness. Supports exactly what Chromium screenshots emit:
// 8-bit, non-interlaced, color type 0/2/6, adaptive per-scanline filters.
// Anything else throws loudly — a silently mis-decoded image would corrupt
// the noise numbers and the blank-canvas contract.
//
// Used by scripts/visual-smoke.mjs (blank-canvas detection + run-to-run noise
// quantification) and tested by test/visual-png.test.mjs.

import { inflateSync, deflateSync, crc32 } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode an 8-bit non-interlaced PNG (color types 0/2/6) into RGBA.
 * @param {Buffer|Uint8Array} buf
 * @returns {{ width: number, height: number, data: Buffer }}
 */
export function decodePNG(buf) {
  const view = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (view.length < 8 || !view.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("not a PNG (bad signature)");
  }
  let off = 8;
  /** @type {null | { width: number, height: number, bitDepth: number, colorType: number, compression: number, filter: number, interlace: number }} */
  let ihdr = null;
  /** @type {Buffer[]} */
  const idat = [];
  let ended = false;
  while (off + 8 <= view.length) {
    const len = view.readUInt32BE(off);
    const type = view.toString("ascii", off + 4, off + 8);
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > view.length) throw new Error(`truncated PNG chunk ${type}`);
    const data = view.subarray(dataStart, dataEnd);
    const crcStored = view.readUInt32BE(dataEnd);
    const crcCalc = crc32(Buffer.concat([view.subarray(off + 4, off + 8), data]));
    if (crcStored !== crcCalc) throw new Error(`CRC mismatch in chunk ${type}`);
    if (type === "IHDR") {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      ended = true;
      break;
    }
    off = dataEnd + 4;
  }
  if (!ihdr) throw new Error("missing IHDR chunk");
  if (!ended) throw new Error("missing IEND chunk");
  if (ihdr.bitDepth !== 8) throw new Error(`unsupported bit depth ${ihdr.bitDepth} (need 8)`);
  if (ihdr.interlace !== 0) throw new Error("interlaced PNGs are not supported");
  if (ihdr.compression !== 0) throw new Error(`unsupported compression method ${ihdr.compression}`);
  if (ihdr.filter !== 0) throw new Error(`unsupported filter method ${ihdr.filter}`);
  const channels = ihdr.colorType === 6 ? 4 : ihdr.colorType === 2 ? 3 : ihdr.colorType === 0 ? 1 : 0;
  if (!channels) throw new Error(`unsupported color type ${ihdr.colorType} (need 0/2/6)`);

  const raw = inflateSync(Buffer.concat(idat));
  const { width, height } = ihdr;
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) {
    throw new Error(`inflated data too short: ${raw.length} < ${height * (stride + 1)}`);
  }

  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride); // previous scanline; zeros above the first row
  for (let y = 0; y < height; y++) {
    const base = y * (stride + 1);
    const filter = raw[base];
    const row = Buffer.from(raw.subarray(base + 1, base + 1 + stride)); // copy: unfilters mutate in place
    switch (filter) {
      case 0:
        break; // None
      case 1:
        for (let x = channels; x < stride; x++) row[x] = (row[x] + row[x - channels]) & 0xff;
        break; // Sub
      case 2:
        for (let x = 0; x < stride; x++) row[x] = (row[x] + prev[x]) & 0xff;
        break; // Up
      case 3:
        for (let x = 0; x < stride; x++) {
          const left = x >= channels ? row[x - channels] : 0;
          row[x] = (row[x] + Math.floor((left + prev[x]) / 2)) & 0xff;
        }
        break; // Average
      case 4:
        for (let x = 0; x < stride; x++) {
          const a = x >= channels ? row[x - channels] : 0;
          const b = prev[x];
          const c = x >= channels ? prev[x - channels] : 0;
          row[x] = (row[x] + paeth(a, b, c)) & 0xff;
        }
        break; // Paeth
      default:
        throw new Error(`unknown PNG filter type ${filter} at scanline ${y}`);
    }
    const outBase = y * width * 4;
    if (channels === 4) {
      row.copy(out, outBase);
    } else if (channels === 3) {
      for (let x = 0; x < width; x++) {
        out[outBase + x * 4] = row[x * 3];
        out[outBase + x * 4 + 1] = row[x * 3 + 1];
        out[outBase + x * 4 + 2] = row[x * 3 + 2];
        out[outBase + x * 4 + 3] = 255;
      }
    } else {
      for (let x = 0; x < width; x++) {
        out[outBase + x * 4] = row[x];
        out[outBase + x * 4 + 1] = row[x];
        out[outBase + x * 4 + 2] = row[x];
        out[outBase + x * 4 + 3] = 255;
      }
    }
    prev = row;
  }
  return { width, height, data: out };
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/**
 * Encode RGBA pixels as an 8-bit non-interlaced PNG (filter 0 rows).
 * Test/fixture helper — the harness only decodes Chromium output.
 * @param {number} width
 * @param {number} height
 * @param {Buffer|Uint8Array} rgba width*height*4 bytes
 * @returns {Buffer}
 */
export function encodePNG(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`encodePNG: pixel buffer is ${rgba.length} bytes, need ${width * height * 4}`);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Color statistics for the blank-canvas contract: a captured scene has
 * hundreds of distinct colors (sky gradient, voxels, HUD-free canvas);
 * an unrendered/cleared canvas collapses to a handful.
 * @param {{ width: number, height: number, data: Buffer }} img
 */
export function pngStats(img) {
  const { width, height, data } = img;
  const n = width * height;
  const counts = new Map();
  let lumaSum = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const key = (r << 16) | (g << 8) | b;
    counts.set(key, (counts.get(key) || 0) + 1);
    lumaSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  let topKey = 0;
  let topN = 0;
  for (const [k, v] of counts) {
    if (v > topN) { topN = v; topKey = k; }
  }
  return {
    pixels: n,
    uniqueColors: counts.size,
    topColorFraction: +(topN / n).toFixed(6),
    topColor: [(topKey >> 16) & 255, (topKey >> 8) & 255, topKey & 255],
    meanLuma: +(lumaSum / n).toFixed(2),
  };
}

/**
 * Per-pixel comparison of two decoded images (max channel delta per pixel).
 * Throws on size mismatch — comparing different viewports is a harness bug.
 * @param {{ width: number, height: number, data: Buffer }} a
 * @param {{ width: number, height: number, data: Buffer }} b
 * @param {{ tolerance?: number }} [opts] count pixels with delta <= tolerance as equal
 */
export function pngDiff(a, b, opts = {}) {
  const tolerance = opts.tolerance || 0;
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`diff size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  }
  const n = a.width * a.height;
  let differing = 0;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < n; i++) {
    let d = 0;
    for (let c = 0; c < 4; c++) {
      const v = Math.abs(a.data[i * 4 + c] - b.data[i * 4 + c]);
      if (v > d) d = v;
    }
    if (d > tolerance) differing++;
    sum += d;
    if (d > max) max = d;
  }
  return {
    pixels: n,
    differingPixels: differing,
    differingPct: +((differing / n) * 100).toFixed(4),
    meanAbsDelta: +(sum / n).toFixed(4),
    maxDelta: max,
    identical: differing === 0,
  };
}