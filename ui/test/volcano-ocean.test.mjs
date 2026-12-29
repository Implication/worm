import test from "node:test";
import assert from "node:assert/strict";
import { build } from "../src/decor/volcano.js";
import * as volcanoSeasons from "../src/volcano-seasons.js";

function makeStubThree() {
  class Color {
    constructor(v = 0xffffff) { this.r = 1; this.g = 1; this.b = 1; this.set(v); }
    set(v) {
      if (typeof v === "string" && v.startsWith("#") && v.length === 7) {
        const n = parseInt(v.slice(1), 16);
        this.r = ((n >> 16) & 255) / 255;
        this.g = ((n >> 8) & 255) / 255;
        this.b = (n & 255) / 255;
      } else if (typeof v === "number") {
        this.r = ((v >> 16) & 255) / 255;
        this.g = ((v >> 8) & 255) / 255;
        this.b = (v & 255) / 255;
      }
      return this;
    }
    copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  }
  class CylinderGeometry { translate() {} }
  class CircleGeometry {
    constructor(r, segs) { this.radius = r; this.segments = segs; }
    rotateX() {}
  }
  class MeshStandardMaterial {
    constructor(opts = {}) { Object.assign(this, opts); this.color = new Color(opts.color ?? 0xffffff); }
  }
  class Mesh {
    constructor(geo, mat) {
      this.geometry = geo; this.material = mat; this.name = "";
      this.position = { x: 0, y: 0, z: 0 };
      this.userData = {};
    }
  }
  class InstancedMesh {
    constructor(geo, mat, count) {
      this.geometry = geo; this.material = mat; this.count = count;
      this.instanceMatrix = { needsUpdate: false };
      this.instanceColor = { needsUpdate: false };
    }
    setMatrixAt() {}
    setColorAt() {}
  }
  const dummy = {
    position: { set() {} },
    rotation: { set() {} },
    scale: { set() {} },
    matrix: {},
    updateMatrix() {},
  };
  return {
    THREE: { Color, CylinderGeometry, CircleGeometry, MeshStandardMaterial, Mesh, InstancedMesh },
    dummy,
  };
}

test("VOLCANO endless Caribbean ocean sits cleanly above horizon y=-0.52 and spans past r=500", () => {
  const { THREE, dummy } = makeStubThree();
  const children = [];
  const decorGroup = { add(m) { children.push(m); } };
  const decorMats = [];
  const tmpColor = new THREE.Color();

  build({ THREE, box: {}, dummy, decorGroup, decorMats, tmpColor, volcanoSeasons });

  const oceanMeshes = children.filter((m) => m.name && m.name.startsWith("volcano-ocean-"));
  assert.equal(oceanMeshes.length, 1, "expected a single continuous radial-gradient ocean disc (zero ring seams)");
  const ocean = oceanMeshes[0];

  // Ocean disc sits cleanly above renderer.js horizon y=-0.52 (margin >= 0.04)
  assert.ok(ocean.position.y >= -0.48, `${ocean.name} y=${ocean.position.y} too close to horizon y=-0.52`);
  // Outer ocean completely swallows the 600x600 horizon skirt
  assert.ok(ocean.userData.oceanRadius >= 500, `expected ocean radius >= 500, got ${ocean.userData.oceanRadius}`);
  // Ocean reads tropical teal/blue, not brown desert
  assert.ok(ocean.material.color.b > ocean.material.color.r, "ocean must read cyan/blue, not desert");
});
