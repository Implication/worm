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

test("DUSK sky dome builds a 3D GLSL twilight shader sphere with moon, clouds, stars, and live fog blending", async () => {
  const { createDuskSkyDome } = await import("../src/decor/dusk-sky.js");
  class Color {
    constructor(c) { this.c = c; this.r = 0; }
    copy(other) { this.c = other.c; return this; }
    set(c) { this.c = c; return this; }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    normalize() {
      const m = Math.hypot(this.x, this.y, this.z) || 1;
      this.x /= m; this.y /= m; this.z /= m;
      return this;
    }
  }
  class SphereGeometry {
    constructor(r, ws, hs) { this.r = r; this.ws = ws; this.hs = hs; this.disposed = false; }
    dispose() { this.disposed = true; }
  }
  class ShaderMaterial {
    constructor(opts) { Object.assign(this, opts); this.disposed = false; }
    dispose() { this.disposed = true; }
  }
  class Mesh {
    constructor(geometry, material) { this.geometry = geometry; this.material = material; this.visible = true; }
  }
  const THREE = { Color, Vector3, SphereGeometry, ShaderMaterial, Mesh, BackSide: 1 };
  const dome = createDuskSkyDome(THREE);
  assert.ok(dome);
  assert.equal(dome.mesh.geometry.r, 280);
  assert.equal(dome.mesh.material.side, THREE.BackSide);
  assert.equal(dome.mesh.material.depthWrite, false);
  assert.equal(dome.mesh.material.fog, false);
  assert.equal(dome.mesh.material.toneMapped, true);
  assert.equal(dome.mesh.renderOrder, -1000);
  assert.equal(dome.mesh.visible, false);
  assert.match(dome.mesh.material.fragmentShader, /fbm\(/);
  assert.match(dome.mesh.material.fragmentShader, /uFogColor/);
  assert.match(dome.mesh.material.fragmentShader, /uMoonDir/);
  assert.match(dome.mesh.material.fragmentShader, /uSunDir/);
  assert.match(dome.mesh.material.fragmentShader, /#include <tonemapping_fragment>/);
  assert.match(dome.mesh.material.fragmentShader, /#include <colorspace_fragment>/);
  assert.ok(dome.mesh.material.uniforms.uMoonDir.value.y < 0.08, "moon sits in visible low-camera sky frame");

  dome.update(0.2, new Color("#123456"), "STORM");
  assert.equal(dome.mesh.material.uniforms.uFogColor.value.c, "#123456");
  assert.ok(dome.mesh.material.uniforms.uTime.value > 0);
  assert.ok(dome.mesh.material.uniforms.uCloudOpacity.value > 0.42);
  assert.ok(dome.mesh.material.uniforms.uSunsetStrength.value < 1.0);

  dome.dispose();
  assert.equal(dome.mesh.geometry.disposed, true);
  assert.equal(dome.mesh.material.disposed, true);
});

test("DUSK sky legacy canvas texture remains available as fallback", async () => {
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
    assert.equal(canvases[0].width, 1024);
    assert.equal(canvases[0].height, 576);
    assert.equal(tex.colorSpace, "srgb");
    const moon = canvases.find((canvas) => canvas.width === 160 && canvas.height === 160);
    assert.ok(moon);
    assert.equal(moon.ctx.globalCompositeOperation, "destination-out");
    assert.ok(canvases[0].ctx.ops.draws.some((draw) => draw.image === moon));
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});
