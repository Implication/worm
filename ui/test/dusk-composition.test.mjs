import { test } from "node:test";
import assert from "node:assert/strict";

import * as dusk from "../src/decor/dusk.js";
import * as tables from "../src/decor/dusk-tables.js";
import { duskWideFogScale, insideIsland, terraceCourseRecords, innerDetailRecords, ISLAND } from "../src/decor/dusk-composition.js";

test("DUSK wide framing retains fog without changing the gameplay baseline", () => {
  assert.equal(duskWideFogScale(23), 1);
  assert.equal(duskWideFogScale(60), 1);
  // 82 is the legacy wide-diorama distance (pre-worm#381); narrow-viewport
  // widening can still push the effective render distance past the 60 cap.
  assert.ok(duskWideFogScale(82) < 0.7, "wide views must reveal the mountain layers");
  assert.ok(duskWideFogScale(100) > 0.4, "wide framing must retain valley fog");
  assert.ok(Math.abs(duskWideFogScale(145) - 0.08) < 1e-9);
  assert.equal(duskWideFogScale(500), 0.08);
});

test("DUSK island and outer landscape have separate bounded footprints", () => {
  assert.ok(dusk.DUSK_ART.worldReach >= 160);
  const slabs = dusk.groundSlabs();
  assert.ok(slabs.length >= 100);
  for (const slab of slabs) {
    if (slab.underlay) {
      assert.ok(slab.size <= 64, "central underlay must remain inside the island");
      continue;
    }
    assert.ok(Math.max(Math.abs(slab.x), Math.abs(slab.z)) <= 35,
      `ground slab escapes the island at ${slab.x},${slab.z}`);
  }
});

test("DUSK island perimeter is an irregular headland around the board", () => {
  const cardinalRadii = [0, Math.PI / 2, Math.PI, -Math.PI / 2].map((angle) => {
    let edge = 0;
    for (let radius = 20; radius <= 35; radius += 0.5) {
      if (insideIsland(Math.cos(angle) * radius, Math.sin(angle) * radius)) edge = radius;
    }
    return edge;
  });
  assert.ok(Math.max(...cardinalRadii) - Math.min(...cardinalRadii) >= 5,
    "cardinal edges must form distinct headlands and bays");
  for (const [x, z] of [[0, 0], [10, 7], [-10, -7]]) {
    assert.ok(insideIsland(x, z), `playable center is outside the island at ${x},${z}`);
  }
  assert.ok(!insideIsland(35, 35), "the old square corner must not survive");
  const rows = new Map();
  for (const slab of dusk.groundSlabs()) {
    if (slab.underlay) continue;
    if (!rows.has(slab.z)) rows.set(slab.z, []);
    rows.get(slab.z).push(slab.x);
  }
  const extents = [...rows.values()].map((xs) => Math.max(...xs.map((x) => Math.abs(x))));
  assert.ok(new Set(extents).size >= 8, "coarse rows must not form long straight island sides");
});

test("DUSK inner detail is deterministic, grounded, and clear of the arena", () => {
  const records = innerDetailRecords();
  assert.deepEqual(records, innerDetailRecords());
  assert.ok(records.length >= 12);
  assert.ok(records.some((record) => record.type === "tree"));
  assert.ok(records.some((record) => record.type === "grave"));
  for (const record of records) {
    assert.ok(insideIsland(record.x, record.z), `detail escapes the headland at ${record.x},${record.z}`);
    assert.ok(Math.abs(record.x) > 10.5 || Math.abs(record.z) > 7.5,
      `detail overlaps the playable board at ${record.x},${record.z}`);
    assert.ok(record.y === 0, "inner detail must sit on the island surface");
    for (const terrace of tables.TERRACES) {
      assert.ok(Math.abs(record.x - terrace.x) > terrace.w / 2
        || Math.abs(record.z - terrace.z) > terrace.d / 2,
      `detail overlaps terrace at ${record.x},${record.z}`);
    }
  }
});

test("DUSK foreground graveyard stays inside the headland and clear of the arena", () => {
  const rows = tables.GRAVES.filter(([, z]) => z >= 25);
  assert.ok(rows.length >= 6, "foreground graveyard rows must be present");
  for (const [x, z] of rows) {
    assert.ok(insideIsland(x, z), `foreground grave escapes the headland at ${x},${z}`);
    assert.ok(Math.abs(x) > 10.5 || Math.abs(z) > 7.5,
      `foreground grave overlaps the playable board at ${x},${z}`);
  }
});

test("DUSK terraces step outward without crossing the playable board", () => {
  for (const terrace of tables.TERRACES) {
    const courses = terraceCourseRecords(terrace);
    assert.equal(courses.length, 4);
    assert.ok(courses[0].sx > courses[3].sx && courses[0].sz > courses[3].sz,
      "lower courses must form broad retaining steps");
    assert.equal(courses[3].sx, terrace.w, "upper terrace width must preserve its landmarks");
    assert.equal(courses[3].sz, terrace.d, "upper terrace depth must preserve its landmarks");
    const lower = courses[0];
    if (terrace.z < -7.5) {
      assert.ok(lower.z + lower.sz / 2 > terrace.z + terrace.d / 2,
        "north ridge must show its south retaining steps");
    }
    if (terrace.x < -10.5) {
      assert.ok(lower.x + lower.sx / 2 > terrace.x + terrace.w / 2,
        "west graveyard must show its east retaining steps");
    }
    for (const course of courses) {
      const left = course.x - course.sx / 2, right = course.x + course.sx / 2;
      const north = course.z - course.sz / 2, south = course.z + course.sz / 2;
      assert.ok(right <= 10.5 || left >= -10.5 || south <= -7.5 || north >= 7.5,
        `terrace course crosses the board at ${course.x},${course.z}`);
    }
  }
});

test("DUSK cliff skirt grounds the island edge in deep layered rock", () => {
  assert.equal(typeof dusk.cliffRecords, "function");
  const cliffs = dusk.cliffRecords();
  assert.ok(cliffs.length >= 100);
  assert.ok(Math.min(...cliffs.map((part) => part.y)) <= -11);
  assert.deepEqual(new Set(cliffs.map((part) => part.side)), new Set(["N", "S", "E", "W"]));
  for (const part of cliffs) {
    assert.ok(part.sy >= 2, "cliff courses must be solid rock, not floating slabs");
    assert.ok(Math.max(Math.abs(part.x), Math.abs(part.z)) <= 44);
  }
});

test("DUSK valley cottages and mountains are rooted below the island", () => {
  assert.equal(typeof dusk.valleyRecords, "function");
  const valley = dusk.valleyRecords();
  assert.ok(valley.length >= 4);
  assert.ok(valley.every((record) => record.y <= -12));
  const mountains = dusk.rangeRecords();
  assert.ok(mountains.length >= 16);
  assert.ok(mountains.every((record) => record.y <= -12),
    "mountains must rise from the valley, not from artificial support columns");
  assert.ok(mountains.every((record) => Number.isFinite(record.s) && record.s > 0));
});

test("DUSK valley homes occupy the visible inner valley band", () => {
  const valley = dusk.valleyRecords();
  assert.ok(valley.length >= 8);
  assert.ok(valley.some((record) => record.z > 0 && Math.abs(record.x) >= 45),
    "low valley homes must flank the visible foreground, not hide behind the island");
  for (const record of valley) {
    const radius = Math.hypot(record.x, record.z);
    assert.ok(radius >= 48 && radius <= 70, `valley home is outside the inner band at ${record.x},${record.z}`);
    assert.ok(record.z < 20, `valley home is in the camera foreground at ${record.x},${record.z}`);
  }
});

test("DUSK island underlay stays inside the irregular footprint", () => {
  const underlay = dusk.groundSlabs().find((slab) => slab.underlay);
  assert.ok(underlay, "central underlay is missing");
  assert.ok(underlay.size <= 40, "central underlay is too large for the headland");
  for (const [x, z] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    assert.ok(insideIsland(x * underlay.size / 2, z * underlay.size / 2),
      "underlay corner escapes the island footprint");
  }
});

test("DUSK cliff courses form a continuous tapered rock face", () => {
  const stacks = new Map();
  for (const part of dusk.cliffRecords().filter((item) => item.side === "S")) {
    const key = `${part.baseX},${part.baseZ}`;
    if (!stacks.has(key)) stacks.set(key, []);
    stacks.get(key).push(part);
  }
  const center = [...stacks.values()].sort((a, b) => b[0].baseZ - a[0].baseZ || Math.abs(a[0].baseX) - Math.abs(b[0].baseX))[0]
    .sort((a, b) => a.level - b.level);
  assert.equal(center.length, 5);
  for (let i = 1; i < center.length; i++) {
    const previous = center[i - 1], current = center[i];
    assert.ok(current.z > previous.z, "lower cliff courses must step outward");
    assert.ok(current.y + current.sy >= previous.y, "cliff courses must overlap vertically");
  }
});

test("DUSK valley terrain is a finite ring outside the island, not an infinite plane", () => {
  assert.equal(typeof dusk.valleySlabs, "function");
  const slabs = dusk.valleySlabs();
  assert.ok(slabs.length >= 80);
  for (const slab of slabs) {
    const radius = Math.hypot(slab.x, slab.z);
    assert.ok(radius >= 48, `valley slab intrudes into island at ${slab.x},${slab.z}`);
    assert.ok(radius <= 160, `valley slab escapes finite terrain at ${slab.x},${slab.z}`);
    assert.ok(slab.y + slab.sy <= 0.5, `valley slab rises above the landscape at ${slab.x},${slab.z}`);
    if (radius < 58) assert.ok(slab.y + slab.sy <= -13.9, `inner valley buries the cottages at ${slab.x},${slab.z}`);
  }
});

test("DUSK far ground fills the landscape without entering the island", () => {
  const slabs = dusk.farGroundSlabs();
  assert.ok(slabs.length >= 100);
  for (const slab of slabs) {
    const half = slab.size / 2;
    const nearest = Math.hypot(
      Math.max(Math.abs(slab.x) - half, 0),
      Math.max(Math.abs(slab.z) - half, 0),
    );
    assert.ok(nearest >= 48, `far ground enters the island at ${slab.x},${slab.z}`);
    assert.ok(nearest <= 170, `far ground exceeds the landscape at ${slab.x},${slab.z}`);
  }
});

test("DUSK central valley floor closes the underside below the island", () => {
  const slabs = dusk.valleyFloorSlabs();
  assert.equal(slabs.length, 1);
  assert.equal(slabs[0].floor, true);
  assert.ok(slabs[0].size / 2 >= 35, "central floor must cover the island footprint");
});

test("DUSK outer valley stays grounded beneath the distant hills", () => {
  const slabs = dusk.valleySlabs();
  const outer = slabs.filter((slab) => Math.hypot(slab.x, slab.z) > 130);
  assert.ok(outer.length > 0);
  for (const slab of outer) {
    const top = slab.baseY + slab.height;
    assert.ok(top >= ISLAND.valleyY - 0.2 && top <= ISLAND.valleyY + 0.2,
      "the outer valley must stay near the valley floor, not form a wall");
  }
  const far = dusk.farGroundSlabs();
  assert.ok(far.every((slab) => Number.isFinite(slab.y) && slab.baseY + slab.height >= ISLAND.valleyY - 0.2),
    "far ground must support the distant range");
});

test("DUSK terrain adds rolling foothills outside the island", () => {
  const records = dusk.terrainRecords();
  assert.ok(records.length >= 100);
  assert.ok(records.some((record) => record.kind === "hill" && record.sy > 2));
  for (const record of records) {
    assert.ok(Number.isFinite(record.x) && Number.isFinite(record.z) && Number.isFinite(record.sy));
    assert.ok(Math.hypot(record.x, record.z) >= 44);
    assert.ok(!insideIsland(record.x, record.z), `terrain entered island at ${record.x},${record.z}`);
    if (record.kind !== "cap") assert.ok(record.y <= -0.1, `terrain floats above the island at ${record.x},${record.z}`);
    assert.ok(record.y + record.sy <= 8, `terrain is too tall at ${record.x},${record.z}`);
  }
});

test("DUSK outer forest fills the middle distance without entering the island", () => {
  const records = dusk.outerForestRecords();
  assert.ok(records.length >= 100);
  for (const tree of records) {
    assert.ok(Math.hypot(tree.x, tree.z) >= 44);
    assert.ok(!insideIsland(tree.x, tree.z), `forest entered island at ${tree.x},${tree.z}`);
    assert.ok(tree.s >= 0.65 && tree.s <= 1.3);
  }
});

test("DUSK distant hills use moss and stone rather than an alpine snow palette", () => {
  const parts = dusk.mountainTemplate(4, 2);
  assert.ok(parts.some((part) => part.c === tables.P.MOSS || part.c === tables.P.MOSS_L),
    "rolling hills need mossy forms to separate from the cliff rock");
  assert.ok(parts.every((part) => part.c !== tables.P.SNOW && part.c !== tables.P.SNOW_L),
    "DUSK hills must not reuse the Christmas snow cap");
});

test("DUSK mountain bands form a continuous horizon", () => {
  const records = dusk.rangeRecords();
  const buckets = 144;
  const tau = Math.PI * 2;
  const angleDelta = (a, b) => {
    const d = Math.abs(a - b) % tau;
    return Math.min(d, tau - d);
  };
  for (let band = 0; band < tables.RANGE_BANDS.length; band++) {
    const covered = new Set();
    for (const mountain of records.filter((record) => record.band === band)) {
      const template = dusk.mountainTemplate(mountain.seed, mountain.band);
      const cos = Math.cos(mountain.ry), sin = Math.sin(mountain.ry);
      for (const part of template) {
        const lx = part.x * mountain.s, lz = part.z * mountain.s;
        const x = mountain.x + lx * cos + lz * sin;
        const z = mountain.z - lx * sin + lz * cos;
        const distance = Math.hypot(x, z);
        const radius = Math.hypot(part.sx, part.sz) * mountain.s / 2;
        const angle = Math.atan2(z, x);
        const half = Math.asin(Math.min(1, radius / distance));
        for (let i = 0; i < buckets; i++) {
          const candidate = (i / buckets) * tau - Math.PI;
          if (angleDelta(candidate, angle) <= half) covered.add(i);
        }
      }
    }
    assert.equal(covered.size, buckets, `mountain band ${band} leaves horizon gaps`);
  }
});

test("DUSK lower sky stays plum instead of a pink void", () => {
  for (const [offset, color] of tables.DUSK_SKY_STOPS) {
    if (offset < 0.56) continue;
    const channels = color.match(/[a-f\d]{2}/gi).map((channel) => parseInt(channel, 16));
    assert.ok(channels.reduce((sum, channel) => sum + channel, 0) / 3 < 120,
      `lower sky stop ${offset} must not glow pink`);
  }
});

test("DUSK twilight sky has a rose horizon and a plum zenith", () => {
  assert.ok(Array.isArray(tables.DUSK_SKY_STOPS));
  assert.ok(tables.DUSK_SKY_STOPS.length >= 4);
  assert.equal(tables.DUSK_SKY_STOPS[0][1], "#1a0d26");
  assert.ok(tables.DUSK_SKY_STOPS.some(([, color]) => color === "#d88f9f"));
  assert.ok(tables.DUSK_SKY_STOPS.some(([, color]) => color === "#e6a58f"));
  assert.ok(!tables.DUSK_SKY_STOPS.some(([, color]) => color === "#fbbf24"));
});

test("DUSK village cottages sit fully on island slabs and clear of terraces", () => {
  const slabs = dusk.groundSlabs().filter((slab) => !slab.underlay);
  const onSlab = (x, z) => slabs.some((s) => Math.abs(x - s.x) <= s.size / 2 + 0.04 && Math.abs(z - s.z) <= s.size / 2 + 0.04);
  for (const [x, z, y, ry, s] of tables.VILLAGE) {
    assert.equal(y, 0);
    const cos = Math.cos(ry), sin = Math.sin(ry);
    for (const [cx, cz] of [[-2, -1.7], [2, -1.7], [-2, 1.7], [2, 1.7]]) {
      const wx = x + (cx * cos + cz * sin) * s;
      const wz = z + (-cx * sin + cz * cos) * s;
      assert.ok(insideIsland(wx, wz), `village corner outside island at ${wx.toFixed(1)},${wz.toFixed(1)}`);
      assert.ok(onSlab(wx, wz), `village corner missing slab at ${wx.toFixed(1)},${wz.toFixed(1)}`);
      for (const tr of tables.TERRACES) {
        assert.ok(Math.abs(wx - tr.x) > tr.w / 2 || Math.abs(wz - tr.z) > tr.d / 2,
          `village corner hits terrace at ${wx.toFixed(1)},${wz.toFixed(1)}`);
      }
    }
  }
});

test("DUSK ground layers separate vertically to prevent z-fighting", () => {
  const floorTop = ISLAND.valleyY;
  for (const slab of dusk.valleySlabs()) {
    assert.ok(floorTop - (slab.baseY + slab.height) >= 0.15, "valleySlabs too close to valleyFloorSlabs");
  }
  for (const slab of dusk.farGroundSlabs()) {
    assert.ok(floorTop - (slab.baseY + slab.height) >= 0.15, "farGroundSlabs too close to valleyFloorSlabs");
  }
});

test("DUSK cliff strata and talus skirt stay bounded outside the island", async () => {
  const { cliffTalusRecords } = await import("../src/decor/dusk-composition.js");
  const cliffs = dusk.cliffRecords();
  assert.ok(cliffs.some((c) => c.overhang === true));
  assert.ok(cliffs.some((c) => c.ledge === true));
  const talus = cliffTalusRecords();
  assert.ok(talus.length >= 24);
  for (const rock of talus) {
    assert.ok(Number.isFinite(rock.x) && Number.isFinite(rock.z) && Number.isFinite(rock.sy));
    assert.ok(!insideIsland(rock.x, rock.z), `talus rock inside island at ${rock.x.toFixed(1)},${rock.z.toFixed(1)}`);
    assert.ok(Math.hypot(rock.x, rock.z) <= 44);
    assert.ok(rock.y <= ISLAND.valleyY);
  }
});
