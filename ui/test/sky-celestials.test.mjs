// worm#382 — reusable sky-backdrop celestial billboards (decor/sky-celestials.js):
// soft sun/moon discs that themes place on their own celestial arc instead of
// voxel blocks floating in the scene.
import { test } from "node:test";
import assert from "node:assert/strict";

import { makeCelestialTexture, createSkyCelestials } from "../src/decor/sky-celestials.js";

class FakeVec3 {
  constructor() { this.x = 0; this.y = 0; this.z = 0; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class FakeColor {
  constructor(initial) { this.hex = 0xffffff; if (initial !== undefined) this.set(initial); }
  set(v) {
    if (typeof v === "string") this.hex = parseInt(v.replace("#", ""), 16);
    else if (typeof v === "number") this.hex = v;
    else throw new Error("Color.set unsupported: " + String(v));
    return this;
  }
}
class FakeSpriteMaterial {
  constructor(o) {
    Object.assign(this, o);
    this.color = new FakeColor(o && o.color);
    this.disposeCount = 0;
  }
  dispose() { this.disposeCount++; }
}
class FakeSprite {
  constructor(mat) {
    this.material = mat;
    this.position = new FakeVec3();
    this.scale = new FakeVec3();
    this.scale.set(1, 1, 1);
    this.visible = true;
  }
}
class FakeGroup {
  constructor() { this.children = []; this.name = ""; }
  add(child) { this.children.push(child); return this; }
}
class FakeCanvasTexture {
  constructor(canvas) { this.image = canvas; this.disposeCount = 0; }
  dispose() { this.disposeCount++; }
}
const STUB_THREE = {
  Sprite: FakeSprite,
  SpriteMaterial: FakeSpriteMaterial,
  Group: FakeGroup,
  AdditiveBlending: 2,
};

// ---- Texture bake -----------------------------------------------------------

test("texture factory degrades to null without a DOM or CanvasTexture", () => {
  assert.equal(makeCelestialTexture(STUB_THREE, "sun"), null, "no document in node");
  assert.equal(makeCelestialTexture(null, "moon"), null, "null THREE is safe");
  assert.equal(makeCelestialTexture({}, "sun"), null, "no CanvasTexture");
});

function captureStops(kind) {
  const stops = [];
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: null,
        createRadialGradient: () => ({
          addColorStop: (offset, color) => {
            assert.match(color, /^rgba\(255,255,255,[\d.]+\)$/, "white stops with numeric alpha");
            stops.push([offset, parseFloat(color.split(",").pop())]);
          },
        }),
        fillRect: () => {},
      }),
    }),
  };
  try {
    const tex = makeCelestialTexture({ ...STUB_THREE, CanvasTexture: FakeCanvasTexture }, kind);
    assert.ok(tex, `${kind} texture bakes with a DOM`);
    assert.ok(tex.image, "texture carries the canvas");
  } finally {
    globalThis.document = prevDocument;
  }
  return stops;
}

test("sun/moon textures bake monotonic soft-disc gradients ending at zero alpha", () => {
  for (const kind of ["sun", "moon"]) {
    const stops = captureStops(kind);
    assert.ok(stops.length >= 5, `${kind} has a core + halo ramp`);
    assert.equal(stops[0][0], 0, `${kind} starts at the centre`);
    assert.ok(stops[0][1] >= 0.9, `${kind} core is bright`);
    assert.equal(stops[stops.length - 1][0], 1);
    assert.equal(stops[stops.length - 1][1], 0, `${kind} halo fades to zero alpha`);
    for (let i = 1; i < stops.length; i++) {
      assert.ok(stops[i][0] > stops[i - 1][0], `${kind} offsets increase`);
      assert.ok(stops[i][1] <= stops[i - 1][1], `${kind} alpha never climbs back up`);
      assert.ok(stops[i][1] >= 0 && stops[i][1] <= 1, `${kind} alpha stays in [0,1]`);
    }
  }
  const sun = captureStops("sun");
  const moon = captureStops("moon");
  assert.ok(sun[1][0] < moon[1][0], "sun core edge is crisper/tighter than the moon pool");
});

// ---- Layer lifecycle ----------------------------------------------------------

test("createSkyCelestials returns null without Sprite/Group support", () => {
  assert.equal(createSkyCelestials(null), null);
  assert.equal(createSkyCelestials({}), null);
  assert.equal(createSkyCelestials({ Sprite: FakeSprite }), null, "needs SpriteMaterial + Group too");
});

test("setSun/setMoon place, tint, scale and gate visibility by alpha", () => {
  const cel = createSkyCelestials(STUB_THREE);
  assert.ok(cel, "stub THREE builds the layer");
  assert.equal(cel.group.name, "sky-celestials");
  assert.equal(cel.group.children.length, 2);
  assert.ok(cel.group.children.includes(cel.sun) && cel.group.children.includes(cel.moon));

  cel.setSun(112, 28, -105, "#fff3c4", 15, 1);
  assert.ok(cel.sun.visible, "opaque sun shows");
  assert.deepEqual([cel.sun.position.x, cel.sun.position.y, cel.sun.position.z], [112, 28, -105]);
  assert.equal(cel.sun.scale.x, 15);
  assert.equal(cel.sun.scale.y, 15);
  assert.equal(cel.sun.material.color.hex, 0xfff3c4);
  assert.equal(cel.sun.material.opacity, 1);
  assert.equal(cel.sun.material.depthWrite, false, "billboards never write depth");
  assert.equal(cel.sun.material.fog, false, "sky celestials ignore scene fog");
  assert.equal(cel.sun.material.blending, 2, "additive blending");

  cel.setSun(0, 8, -98, "#fff3c4", 15, 0);
  assert.equal(cel.sun.visible, false, "zero alpha hides the disc");

  cel.setMoon(-91, 19.8, -102, "#dbeafe", 9.5, 0.5);
  assert.ok(cel.moon.visible, "partial alpha still shows");
  assert.equal(cel.moon.material.opacity, 0.5);
  assert.equal(cel.moon.material.color.hex, 0xdbeafe);

  cel.hide();
  assert.equal(cel.sun.visible, false);
  assert.equal(cel.moon.visible, false, "hide() covers both bodies");

  cel.dispose();
  assert.equal(cel.sun.material.disposeCount, 1);
  assert.equal(cel.moon.material.disposeCount, 1);
});