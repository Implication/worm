import { test } from "node:test";
import assert from "node:assert/strict";

function makeCanvas() {
  const ops = { arcs: 0, radials: 0, draws: [] };
  const gradient = { addColorStop() {} };
  const ctx = {
    ops,
    createLinearGradient() { return gradient; },
    createRadialGradient() { ops.radials += 1; return gradient; },
    fillRect() {},
    drawImage(image, ...args) { ops.draws.push({ image, args }); },
    beginPath() {},
    arc() { ops.arcs += 1; },
    fill() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
  };
  return { width: 0, height: 0, ctx, getContext() { return ctx; } };
}

test("DUSK sky builds a 16:9 twilight gradient with stars, cirrus wisps, and luminous crescent moon", async () => {
  const previousDocument = globalThis.document;
  const canvases = [];
  globalThis.document = {
    createElement() {
      const canvas = makeCanvas();
      canvases.push(canvas);
      return canvas;
    },
  };
  try {
    const { createDuskSkyTexture } = await import("../src/decor/dusk-sky.js");
    class CanvasTexture {
      constructor(canvas) { this.canvas = canvas; }
    }
    const tex = createDuskSkyTexture({ CanvasTexture, SRGBColorSpace: "srgb", LinearFilter: 1 });
    const sky = canvases[0];
    assert.equal(sky.width, 1024);
    assert.equal(sky.height, 576);
    assert.equal(tex.colorSpace, "srgb");
    assert.equal(tex.generateMipmaps, false);

    const moon = canvases.find((canvas) => canvas.width === 160 && canvas.height === 160);
    assert.ok(moon, "the sky needs a separate high-res moon canvas for a feathered crescent");
    assert.ok(moon.ctx.ops.arcs >= 2, "the crescent is cut from two circular paths");
    assert.ok(moon.ctx.ops.radials >= 3, "the moon uses radial gradients for halo, lit disc, and soft terminator");
    assert.equal(moon.ctx.globalCompositeOperation, "destination-out");
    assert.ok(sky.ctx.ops.draws.some((draw) => draw.image === moon),
      "the moon must be composited into the sky texture");
    assert.ok(sky.ctx.ops.arcs >= 40, "sky includes subtle starlight scatter and horizon cirrus wisps");
    assert.ok(sky.ctx.ops.radials >= 2, "sky paints atmospheric halo and faint earthshine beneath the moon");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});
