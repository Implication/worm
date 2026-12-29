import test from "node:test";
import assert from "node:assert/strict";
import { createVolcanoSkyDome, VOLCANO_SKY_PROFILES } from "../src/decor/volcano-sky.js";
import { THEME_REGISTRY } from "../src/data.js";

function makeStubThree() {
  class Color {
    constructor(v = 0xffffff) { this.r = 1; this.g = 1; this.b = 1; this.set(v); }
    set(v) {
      if (typeof v === "string" && v.startsWith("#") && v.length === 7) {
        const n = parseInt(v.slice(1), 16);
        this.r = ((n >> 16) & 255) / 255;
        this.g = ((n >> 8) & 255) / 255;
        this.b = (n & 255) / 255;
      }
      return this;
    }
    copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
    lerp(c, t) {
      this.r += (c.r - this.r) * t;
      this.g += (c.g - this.g) * t;
      this.b += (c.b - this.b) * t;
      return this;
    }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    normalize() {
      const l = Math.hypot(this.x, this.y, this.z) || 1;
      this.x /= l; this.y /= l; this.z /= l;
      return this;
    }
  }
  let geoDisposed = false, matDisposed = false;
  class SphereGeometry { dispose() { geoDisposed = true; } }
  class ShaderMaterial {
    constructor(opts) { Object.assign(this, opts); }
    dispose() { matDisposed = true; }
  }
  class Mesh {
    constructor(geo, mat) { this.geometry = geo; this.material = mat; this.visible = true; }
  }
  return {
    THREE: { Color, Vector3, SphereGeometry, ShaderMaterial, Mesh, BackSide: 1 },
    disposed: () => ({ geoDisposed, matDisposed }),
  };
}

test("VOLCANO_SKY_PROFILES covers every supported VOLCANO weather state", () => {
  for (const w of THEME_REGISTRY.VOLCANO.weatherSupport) {
    const p = VOLCANO_SKY_PROFILES[w];
    assert.ok(p, `missing sky profile for VOLCANO weather ${w}`);
    assert.match(p.zenith, /^#[0-9a-f]{6}$/i);
    assert.match(p.mid, /^#[0-9a-f]{6}$/i);
    assert.match(p.horizon, /^#[0-9a-f]{6}$/i);
  }
});

test("VOLCANO CLEAR weather uses a bright harmonized tropical sky fog color", () => {
  const clear = THEME_REGISTRY.VOLCANO.weatherOverrides.CLEAR;
  assert.ok(clear.colorBlend >= 0.7, "CLEAR must blend fog cleanly into tropical sky");
  assert.notEqual(clear.fogColor, "#302539", "legacy dark purple void fog must be replaced");
});

test("createVolcanoSkyDome updates smoothly across weather transitions and disposes cleanly", () => {
  const { THREE, disposed } = makeStubThree();
  const dome = createVolcanoSkyDome(THREE);
  assert.ok(dome && dome.mesh);
  assert.equal(dome.mesh.name, "volcano-sky-dome");
  assert.equal(dome.mesh.visible, false);

  dome.update(0.1, "#7ab5cc", "CLEAR");
  const clearSun = dome.uniforms.uSunStrength.value;
  assert.ok(clearSun > 0.9);

  for (let i = 0; i < 20; i++) dome.update(0.1, "#22233d", "STORM");
  assert.ok(dome.uniforms.uSunStrength.value < 0.25, "STORM should dim sun strength smoothly");
  assert.ok(dome.uniforms.uCloudOpacity.value > 0.75, "STORM should raise cloud opacity");

  dome.dispose();
  assert.deepEqual(disposed(), { geoDisposed: true, matDisposed: true });
});
