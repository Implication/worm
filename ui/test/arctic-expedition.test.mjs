// Arctic expedition layer: placement contract, ground coverage, no-meshing audit.
// Run: node ui/test/arctic-expedition.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expeditionBoxes, EXPEDITION_COUNTS } from "../src/decor/arctic-expedition.js";
import { EXPEDITION_PROPS } from "../src/decor/arctic-expedition-tables.js";
import { ARCTIC_ART, groundSlabs, SNOW_COLLAR } from "../src/decor/arctic.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const EXP_SRC = readFileSync(join(HERE, "../src/decor/arctic-expedition.js"), "utf8");
const EXP_TABLES_SRC = readFileSync(join(HERE, "../src/decor/arctic-expedition-tables.js"), "utf8");

function aabb(b) {
  const cos = Math.cos(b.ry || 0), sin = Math.sin(b.ry || 0);
  const hx = (Math.abs(cos) * b.sx + Math.abs(sin) * b.sz) / 2;
  const hz = (Math.abs(sin) * b.sx + Math.abs(cos) * b.sz) / 2;
  return { x0: b.x - hx, x1: b.x + hx, z0: b.z - hz, z1: b.z + hz, y0: b.y, y1: b.y + b.sy };
}

test("expedition layer expands to a substantial, deterministic box set", () => {
  const a = expeditionBoxes();
  const b = expeditionBoxes();
  assert.equal(a.length, b.length);
  // Moving wildlife/residents/gondolas/balloon live in rigs/arctic.js now;
  // the static expedition layer keeps the architectural + ice-sea mass.
  assert.ok(a.length >= 1000, `expected a dense layer, got ${a.length} boxes`);
  assert.deepEqual(a[0], b[0]);
  assert.deepEqual(a[a.length - 1], b[b.length - 1]);
});

test("expedition counts cover every template prop in the art contract", () => {
  for (const [prop, n] of Object.entries(EXPEDITION_COUNTS)) {
    assert.ok(n >= 1, `${prop} authored with zero placements`);
  }
  for (const prop of Object.keys(EXPEDITION_PROPS)) {
    assert.ok(EXPEDITION_COUNTS[prop] >= 1, `${prop} has no placement count`);
  }
  assert.equal(ARCTIC_ART.counts.ship, 1);
  assert.equal(ARCTIC_ART.counts.lighthouse, 1);
  assert.equal(ARCTIC_ART.counts.radarStation, 1);
  assert.equal(ARCTIC_ART.counts.drillRig, 1);
  assert.equal(ARCTIC_ART.counts.skiPlane, 1);
  assert.equal(ARCTIC_ART.counts.weatherBalloon, 1);
  assert.equal(ARCTIC_ART.counts.polynya, 1);
  assert.equal(ARCTIC_ART.counts.sealPan, 1);
  assert.equal(ARCTIC_ART.counts.rookery, 1);
  assert.equal(ARCTIC_ART.counts.campfire, 1);
  assert.equal(ARCTIC_ART.counts.crystalGarden, 1);
  assert.equal(ARCTIC_ART.counts.seracSpire, 9);
  assert.equal(ARCTIC_ART.counts.glacierWall, 3);
  assert.equal(ARCTIC_ART.counts.personRed, 3);
  assert.equal(ARCTIC_ART.counts.personBlue, 6);
  assert.equal(ARCTIC_ART.counts.personAmber, 4);
  assert.ok(ARCTIC_ART.counts.barrel > EXPEDITION_COUNTS.barrel,
    "expedition barrels add to the base village count instead of replacing it");
});

test("expedition boxes stay off the playfield rectangle", () => {
  for (const b of expeditionBoxes()) {
    const r = aabb(b);
    if (r.y1 <= -0.1) continue;
    const ox = Math.min(r.x1, ARCTIC_ART.board.x) - Math.max(r.x0, -ARCTIC_ART.board.x);
    const oz = Math.min(r.z1, ARCTIC_ART.board.z) - Math.max(r.z0, -ARCTIC_ART.board.z);
    assert.ok(!(ox > 0.01 && oz > 0.01),
      `${b.owner} intrudes the board at (${b.x.toFixed(1)}, ${b.z.toFixed(1)})`);
  }
});

test("every expedition box rests over snow or water slabs", () => {
  const rects = groundSlabs().map((s) => ({
    x0: s.x - s.size / 2, x1: s.x + s.size / 2,
    z0: s.z - s.size / 2, z1: s.z + s.size / 2,
  }));
  for (const [x, z, w, d] of SNOW_COLLAR) {
    rects.push({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 });
  }
  const covered = (x, z) => rects.some((r) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1);
  const bad = new Map();
  for (const b of expeditionBoxes()) {
    const r = aabb(b);
    const corners = [[r.x0, r.z0], [r.x1, r.z0], [r.x0, r.z1], [r.x1, r.z1]];
    if (!corners.every(([x, z]) => covered(x, z))) {
      if (!bad.has(b.owner)) bad.set(b.owner, [b.x, b.z]);
    }
  }
  assert.equal(bad.size, 0,
    `uncovered: ${[...bad].map(([k, [x, z]]) => `${k}@${x.toFixed(1)},${z.toFixed(1)}`).join("; ")}`);
});

test("expedition props do not mesh: no footprints overlap across owners", () => {
  const items = expeditionBoxes().map((b) => ({ b, r: aabb(b) }));
  const cell = 8;
  const grid = new Map();
  for (let i = 0; i < items.length; i++) {
    const r = items[i].r;
    for (let gx = Math.floor(r.x0 / cell); gx <= Math.floor(r.x1 / cell); gx++) {
      for (let gz = Math.floor(r.z0 / cell); gz <= Math.floor(r.z1 / cell); gz++) {
        const k = `${gx},${gz}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  }
  const tested = new Set();
  const hits = [];
  for (const idxs of grid.values()) {
    for (let ii = 0; ii < idxs.length; ii++) {
      for (let jj = ii + 1; jj < idxs.length; jj++) {
        const i = idxs[ii], j = idxs[jj];
        const pk = i < j ? i * 100000 + j : j * 100000 + i;
        if (tested.has(pk)) continue;
        tested.add(pk);
        const A = items[i], B = items[j];
        if (A.b.owner === B.b.owner) continue;
        const ox = Math.min(A.r.x1, B.r.x1) - Math.max(A.r.x0, B.r.x0);
        const oz = Math.min(A.r.z1, B.r.z1) - Math.max(A.r.z0, B.r.z0);
        const oy = Math.min(A.r.y1, B.r.y1) - Math.max(A.r.y0, B.r.y0);
        if (!(ox > 0.06 && oz > 0.06 && oy > 0.05)) continue;
        const other = A.b.owner === "narwhal" ? B.b : B.b.owner === "narwhal" ? A.b : null;
        if (other && other.owner !== "narwhal" && other.list === "water") {
          // narwhals surface through the polynya water by design; any other touch flags.
          continue;
        }
        hits.push(`${A.b.owner}@(${A.b.x.toFixed(1)},${A.b.z.toFixed(1)}) x ${B.b.owner}@(${B.b.x.toFixed(1)},${B.b.z.toFixed(1)})`);
      }
    }
  }
  assert.deepEqual(hits.slice(0, 10), [], `${hits.length} overlapping owner pairs`);
});

test("expedition modules stay pure scenery: leaf tables, no DOM or db() fallback", () => {
  const tableImports = [...EXP_TABLES_SRC.matchAll(/^\s*import\b[^;]*?from\s+["']([^"']+)["']/gm)]
    .map((m) => m[1]);
  assert.deepEqual(tableImports, ["./arctic-tables.js"],
    "expedition tables only pull palette/template helpers from arctic-tables");
  assert.ok(!/\b(document|window|requestAnimationFrame|localStorage)\b/.test(EXP_SRC),
    "expedition geometry must stay DOM-free");
  assert.ok(!/\bdb\s*\(/.test(EXP_SRC), "expedition layer must not call db()");
});
