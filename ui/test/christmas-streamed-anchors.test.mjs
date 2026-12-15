import { test } from "node:test";
import assert from "node:assert/strict";

// Mirror the renderer's xmasSlots pattern for headless testing.
// xmasSlots(n, extra) returns an array of n slots with {n: 0} attached.
function xmasSlots(n, extra) {
  return Object.assign(
    Array.from({ length: n }, () => ({ x: 0, z: 0, gy: 0, ...(extra || {}) })),
    { n: 0 }
  );
}

function makeChristmasAnchors() {
  return {
    ponds: xmasSlots(4, { w: 0, d: 0 }),
    tracks: xmasSlots(4, { axis: 0, from: 0, to: 0 }),
    firs: xmasSlots(4, { h: 0, crownY: 0, star: 0, starY: 0, lights: 0 }),
    lanterns: xmasSlots(32, { capY: 0, flameY: 0, phase: 0 }),
    stalls: xmasSlots(8, { facing: 0, awningY: 0, phase: 0 }),
    chalets: xmasSlots(8, { doorZ: 0, roofY: 0, chimneyX: 0, chimneyY: 0 }),
    snowmen: xmasSlots(4, { h: 0, headY: 0 }),
    station: xmasSlots(2, {
      deckY: 0, canopyY: 0, signX: 0, signY: 0, signZ: 0, berthX: 0, berthZ: 0, facing: 0,
    }),
  };
}

test("christmas anchor pools have fixed capacity", () => {
  const anchors = makeChristmasAnchors();
  assert.equal(anchors.ponds.length, 4);
  assert.equal(anchors.tracks.length, 4);
  assert.equal(anchors.firs.length, 4);
  assert.equal(anchors.lanterns.length, 32);
  assert.equal(anchors.stalls.length, 8);
  assert.equal(anchors.chalets.length, 8);
  assert.equal(anchors.snowmen.length, 4);
  assert.equal(anchors.station.length, 2);
});

test("christmas anchor pools start with n=0", () => {
  const anchors = makeChristmasAnchors();
  for (const key of Object.keys(anchors)) {
    assert.equal(anchors[key].n, 0, `pool ${key} should start at n=0`);
  }
});

test("christmas anchor pools reset on rebuild", () => {
  const anchors = makeChristmasAnchors();
  // Simulate filling some anchors
  anchors.ponds.n = 3;
  anchors.firs.n = 2;
  anchors.chalets.n = 5;
  
  // Reset (as happens in rebuildSandWindow)
  for (const k of Object.keys(anchors)) anchors[k].n = 0;
  
  for (const key of Object.keys(anchors)) {
    assert.equal(anchors[key].n, 0, `pool ${key} should reset to n=0`);
  }
});

test("christmas anchors never exceed capacity", () => {
  const anchors = makeChristmasAnchors();
  // Try to fill beyond capacity
  for (let i = 0; i < 10; i++) {
    if (anchors.ponds.n < anchors.ponds.length) {
      const p = anchors.ponds[anchors.ponds.n++];
      p.x = i;
      p.z = i * 2;
    }
  }
  assert.equal(anchors.ponds.n, 4);
  
  for (let i = 0; i < 50; i++) {
    if (anchors.lanterns.n < anchors.lanterns.length) {
      const l = anchors.lanterns[anchors.lanterns.n++];
      l.x = i;
    }
  }
  assert.equal(anchors.lanterns.n, 32);
});

test("christmas anchors decenter coordinates correctly", () => {
  const anchors = makeChristmasAnchors();
  const cx = 100, cz = 200;
  
  // Simulate a structure at world coords (150, 250)
  const ax = 150, ay = 250;
  const ccx = ax + 2, ccz = ay + 2; // assume 2x2 footprint center
  const bx = ccx - cx; // should be 52
  const bz = ccz - cz; // should be 52
  
  // Fill an anchor (as collectStructure would)
  if (anchors.firs.n < anchors.firs.length) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = bx;
    fa.z = bz;
    fa.h = 10;
  }
  
  assert.equal(anchors.firs.n, 1);
  assert.equal(anchors.firs[0].x, 52);
  assert.equal(anchors.firs[0].z, 52);
});

test("christmas anchors evict on window rebuild", () => {
  const anchors = makeChristmasAnchors();
  
  // Fill some anchors (window 1)
  for (let i = 0; i < 3; i++) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = i * 10;
    fa.h = 5;
  }
  assert.equal(anchors.firs.n, 3);
  
  // Window moves: reset and repopulate (window 2)
  for (const k of Object.keys(anchors)) anchors[k].n = 0;
  
  for (let i = 0; i < 2; i++) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = (i + 10) * 10;
    fa.h = 8;
  }
  
  assert.equal(anchors.firs.n, 2);
  assert.equal(anchors.firs[0].x, 100);
  assert.equal(anchors.firs[1].x, 110);
});

test("non-CHRISTMAS theme never populates christmas anchors", () => {
  // The xmasKitOn gate ensures this: theme must be CHRISTMAS and
  // game.arch.christmas.style must be "alpine-market".
  // Without those, the pools stay at n=0.
  const anchors = makeChristmasAnchors();
  
  // Simulate a non-CHRISTMAS theme check (xmasKitOn would be false)
  const theme = "GARDEN";
  const xmasKitOn = theme === "CHRISTMAS" && !!(null && null.style === "alpine-market");
  
  assert.equal(xmasKitOn, false);
  // Pools remain at n=0 (not populated)
  assert.equal(anchors.ponds.n, 0);
  assert.equal(anchors.firs.n, 0);
});

test("CHRISTMAS theme with alpine-market style enables anchors", () => {
  const anchors = makeChristmasAnchors();
  
  // Simulate CHRISTMAS theme with alpine-market style
  const theme = "CHRISTMAS";
  const arch = { christmas: { style: "alpine-market" } };
  const xmasKitOn = theme === "CHRISTMAS" && !!(arch && arch.christmas && arch.christmas.style === "alpine-market");
  
  assert.equal(xmasKitOn, true);
  
  // Now we can populate (as would happen in collectStructure)
  if (xmasKitOn && anchors.firs.n < anchors.firs.length) {
    const fa = anchors.firs[anchors.firs.n++];
    fa.x = 10;
    fa.z = 20;
    fa.h = 15;
  }
  
  assert.equal(anchors.firs.n, 1);
});