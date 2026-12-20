import { test } from "node:test";
import assert from "node:assert/strict";

function makeCanvas() {
  const ops = { arcs: 0, draws: [] };
  const gradient = { addColorStop() {} };
  const ctx = {
    ops,
    createLinearGradient() { return gradient; },
    createRadialGradient() { return gradient; },
    fillRect() {},
    drawImage(image, ...args) { ops.draws.push({ image, args }); },
    beginPath() {},
    arc() { ops.arcs += 1; },
    fill() {},
    save() {},
    restore() {},
  };
  return { width: 0, height: 0, ctx, getContext() { return ctx; } };
}

test("DUSK sky paints a crescent moon into the static background", async () => {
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
    createDuskSkyTexture({ CanvasTexture, SRGBColorSpace: "srgb", LinearFilter: 1 });
    const moon = canvases.find((canvas) => canvas.width === 64 && canvas.height === 64);
    assert.ok(moon, "the sky needs a separate moon canvas for a transparent crescent");
    assert.ok(moon.ctx.ops.arcs >= 2, "the crescent is cut from two circular paths");
    assert.equal(moon.ctx.globalCompositeOperation, "destination-out");
    assert.ok(canvases[0].ctx.ops.draws.some((draw) => draw.image === moon),
      "the moon must be composited into the sky texture");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});
