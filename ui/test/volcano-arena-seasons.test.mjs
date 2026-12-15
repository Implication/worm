// worm#185 / K1 — decor-level wiring tests for the four seasonal stills.
// The pure geometry contract lives in test/volcano-seasons.test.mjs; this
// file pins the INTEGRATION: the pose records reach the instanced batches and
// the anchor pools 1:1, the review seam (ctx override -> ?volcanoSeason= ->
// default) resolves as specified, and every still stays inside the arena's
// draw budget, pool capacities and spawn clearing.
//
// Harness mirrors test/volcano-arena.test.mjs (THREE stubs + makeCtx) and
// decor/index.js's ctx contract (volcanoSeasons injected, import-free decor).
import test from "node:test";
import assert from "node:assert/strict";
import { build as buildVolcano } from "../src/decor/volcano.js";
import { buildThemeDecor } from "../src/decor/index.js";
import { makeVolcanoAnchors as makeAnchors } from "../src/volcano-kit.js";
import * as seasonsMod from "../src/volcano-seasons.js";

// ---------------------------------------------------------------------------
// THREE stubs (class-shape only — same pattern as the other unit tests).
// ---------------------------------------------------------------------------
class FakeColor {
  constructor(c) { this.r = 1; this.g = 1; this.b = 1; if (c !== undefined) this.set(c); }
  set(c) {
    if (typeof c === "number") {
      this.r = ((c >> 16) & 255) / 255; this.g = ((c >> 8) & 255) / 255; this.b = (c & 255) / 255;
    } else if (typeof c === "string") {
      const h = c.replace("#", "");
      this.r = parseInt(h.slice(0, 2), 16) / 255;
      this.g = parseInt(h.slice(2, 4), 16) / 255;
      this.b = parseInt(h.slice(4, 6), 16) / 255;
    }
    return this;
  }
}
class FakeVec3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
}
class FakeEuler {
  constructor() { this.x = 0; this.y = 0; this.z = 0; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class FakeGeometry {
  constructor(type, parameters = {}) { this.type = type; this.parameters = parameters; }
  translate() { return this; }
  dispose() { this.disposed = true; }
}
class FakeCylinderGeometry extends FakeGeometry {
  constructor(rt, rb, h, rs) { super("CylinderGeometry", { radiusTop: rt, radiusBottom: rb, height: h, radialSegments: rs }); }
}
class FakeBoxGeometry extends FakeGeometry {
  constructor() { super("BoxGeometry", { width: 1, height: 1, depth: 1 }); }
}
class FakeMaterial {
  constructor(o = {}) {
    Object.assign(this, o);
    if (o.color !== undefined) this.color = new FakeColor(o.color);
    if (o.emissive !== undefined) this.emissive = new FakeColor(o.emissive);
  }
  dispose() { this.disposed = true; }
}
class FakeObject3D {
  constructor() {
    this.position = new FakeVec3();
    this.rotation = new FakeEuler();
    this.scale = new FakeVec3(1, 1, 1);
    this.matrix = null;
  }
  updateMatrix() {
    this.matrix = {
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
      rotation: { y: this.rotation.y },
      scale: { x: this.scale.x, y: this.scale.y, z: this.scale.z },
    };
    return this.matrix;
  }
}
class FakeInstancedMesh {
  constructor(geo, mat, count) {
    this.geometry = geo; this.material = mat;
    this.count = count;
    this.isInstancedMesh = true;
    this.instanceMatrix = { needsUpdate: false, setUsage() {} };
    this.instanceColor = null;
    this.frustumCulled = true;
    this._instances = [];
    this._colors = [];
  }
  setMatrixAt(i, m) { this._instances[i] = m; }
  setColorAt(i, c) {
    if (!this.instanceColor) {
      this.instanceColor = { needsUpdate: false, array: new Float32Array(this.count * 3) };
    }
    this.instanceColor.array[i * 3] = c.r;
    this.instanceColor.array[i * 3 + 1] = c.g;
    this.instanceColor.array[i * 3 + 2] = c.b;
    this._colors[i] = { r: c.r, g: c.g, b: c.b };
  }
}
class FakeGroup {
  constructor() { this.children = []; this.isGroup = true; }
  add(c) { this.children.push(c); }
  clear() { this.children.length = 0; }
}
const THREE_STUB = {
  Color: FakeColor,
  MeshStandardMaterial: FakeMaterial,
  MeshBasicMaterial: FakeMaterial,
  InstancedMesh: FakeInstancedMesh,
  CylinderGeometry: FakeCylinderGeometry,
  BoxGeometry: FakeBoxGeometry,
  Object3D: FakeObject3D,
  Group: FakeGroup,
  DynamicDrawUsage: 35048,
};

// ---------------------------------------------------------------------------
// Harness — mirrors decor/index.js's ctx contract for the VOLCANO lane.
// ---------------------------------------------------------------------------
function makeCtx(season) {
  const decorGroup = new FakeGroup();
  const box = new FakeBoxGeometry();
  const db = (x, baseY, z, sx, sy, sz, color, emissive = null, ei = 1) => {
    const mesh = {
      isMesh: true,
      position: { x, y: baseY + sy / 2, z },
      scale: { x: sx, y: sy, z: sz },
      color, emissive, ei,
    };
    decorGroup.add(mesh);
    return mesh;
  };
  const ctx = {
    THREE: THREE_STUB, box, dummy: new FakeObject3D(), decorGroup, decorMats: [], tmpColor: new FakeColor(), db,
    volcanoSeasons: seasonsMod,
  };
  if (season !== undefined && season !== null) ctx.volcanoSeason = season;
  return ctx;
}

const CAPS = {
  vents: 128, magma: 1024, waters: 512, lanterns: 256, palms: 128, flora: 192,
  caps: 1024, blocks: 4096, windows: 1024, paths: 64, lanes: 32,
};

const CLEAR_X = 12.0;
const CLEAR_Z = 9.0;
function overlapsClearing(x, z, hx, hz) {
  return Math.abs(x) - hx < CLEAR_X && Math.abs(x) + hx > -CLEAR_X
    && Math.abs(z) - hz < CLEAR_Z && Math.abs(z) + hz > -CLEAR_Z;
}

function buildSeason(season) {
  const ctx = makeCtx(season);
  const anchors = makeAnchors();
  ctx.volcanoAnchors = anchors;
  buildVolcano(ctx);
  return { ctx, anchors };
}

// Batch identification (makeBatch signatures are stable in decor/volcano.js).
const findBatch = (ctx, pred) => ctx.decorGroup.children.find((c) => c.isInstancedMesh && pred(c));
const hexBatchOf = (ctx) => findBatch(ctx, (c) => c.geometry.type === "CylinderGeometry" && c.geometry.parameters.radialSegments === 6);
const stonesBatchOf = (ctx) => findBatch(ctx, (c) => c.geometry.type === "BoxGeometry" && c.material.roughness === 0.95 && !c.material.emissive);
const foamsBatchOf = (ctx) => findBatch(ctx, (c) => c.material.roughness === 0.6 && c.material.emissive);

const snap = (ctx, anchors) => {
  const meshes = ctx.decorGroup.children.map((c) => {
    if (c.isInstancedMesh) {
      return `I:${c.count}:${JSON.stringify(c._instances)}:${JSON.stringify(c._colors)}`;
    }
    return `M:${c.position.x},${c.position.y},${c.position.z}:${c.scale.x},${c.scale.y},${c.scale.z}`;
  });
  const ancs = Object.keys(CAPS).map((k) => {
    const p = anchors[k];
    return `${k}:${p.n}:` + Array.from({ length: p.n }, (_, i) => {
      const a = p[i];
      return [a.x, a.y, a.z, a.sx, a.sy, a.sz, a.kind, a.color, a.yaw, a.phase].join(",");
    }).join("|");
  });
  return meshes.join(";") + "##" + ancs.join("##");
};

const SEASONS = seasonsMod.VOLCANO_SEASONS;
const PK = { x: -25, z: -19 };

// ---------------------------------------------------------------------------
// 1. Every still builds inside the arena's draw budget.
// ---------------------------------------------------------------------------
test("seasons: all four stills build into instanced batches within budget", () => {
  for (const s of SEASONS) {
    const { ctx } = buildSeason(s);
    assert.ok(ctx.decorGroup.children.length < 40, `${s}: static batches stay within draw budget`);
    const instanced = ctx.decorGroup.children.filter((c) => c.isInstancedMesh);
    assert.ok(instanced.length >= 4, `${s}: expected >=4 instanced batches, got ${instanced.length}`);
    assert.ok(instanced.reduce((sum, m) => sum + m.count, 0) > 500, `${s}: instance budget`);
    assert.ok(hexBatchOf(ctx) && stonesBatchOf(ctx) && foamsBatchOf(ctx), `${s}: hex/stones/foam batches present`);
    assert.ok(ctx.decorMats.length >= 4, `${s}: batch materials registered for disposal`);
  }
});

// ---------------------------------------------------------------------------
// 2. Wiring: batch/anchor deltas equal the pose record deltas exactly.
// ---------------------------------------------------------------------------
test("seasons: batch and pool deltas match the pose record counts exactly", () => {
  const base = buildSeason("SPRING_RUNOFF");
  const baseHex = hexBatchOf(base.ctx).count;
  const baseStones = stonesBatchOf(base.ctx).count;
  const baseFoams = foamsBatchOf(base.ctx).count;
  const basePools = Object.fromEntries(Object.keys(CAPS).map((k) => [k, base.anchors[k].n]));
  for (const s of SEASONS) {
    if (s === "SPRING_RUNOFF") continue;
    const { ctx, anchors } = buildSeason(s);
    const pose = seasonsMod.volcanoPeakPose(s);
    const springPose = seasonsMod.volcanoPeakPose("SPRING_RUNOFF");
    assert.equal(hexBatchOf(ctx).count - baseHex, pose.hexes.length - springPose.hexes.length,
      `${s}: hex batch delta must equal the pose hex delta`);
    assert.equal(stonesBatchOf(ctx).count - baseStones, pose.stones.length - springPose.stones.length,
      `${s}: stones batch delta must equal the pose stones delta`);
    assert.equal(foamsBatchOf(ctx).count - baseFoams, pose.foams.length - springPose.foams.length,
      `${s}: foam batch delta must equal the pose foam delta`);
    for (const [pool, key] of [["magma", "magma"], ["vents", "vents"], ["lanterns", "lanterns"], ["waters", "waters"], ["flora", "flora"], ["caps", "caps"]]) {
      assert.equal(anchors[pool].n - basePools[key], pose[key].length - springPose[key].length,
        `${s}: ${pool} pool delta must equal the pose ${key} delta`);
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Wiring: every pose record position actually lands in the built world.
// ---------------------------------------------------------------------------
test("seasons: every pose record lands in the built world (positions exact)", () => {
  for (const s of SEASONS) {
    const { ctx, anchors } = buildSeason(s);
    const pose = seasonsMod.volcanoPeakPose(s);
    const near = (list, x, z) => list.some((p) => Math.abs(p.x - x) < 0.01 && Math.abs(p.z - z) < 0.01);
    const magmaPos = Array.from({ length: anchors.magma.n }, (_, i) => anchors.magma[i]);
    const ventPos = Array.from({ length: anchors.vents.n }, (_, i) => anchors.vents[i]);
    const waterPos = Array.from({ length: anchors.waters.n }, (_, i) => anchors.waters[i]);
    const floraPos = Array.from({ length: anchors.flora.n }, (_, i) => anchors.flora[i]);
    const lanternPos = Array.from({ length: anchors.lanterns.n }, (_, i) => anchors.lanterns[i]);
    for (const m of pose.magma) assert.ok(near(magmaPos, m.x, m.z), `${s}: magma record at (${m.x},${m.z}) missing from anchors`);
    for (const v of pose.vents) assert.ok(near(ventPos, v.x, v.z), `${s}: vent record at (${v.x},${v.z}) missing from anchors`);
    for (const w of pose.waters) assert.ok(near(waterPos, w.x, w.z), `${s}: water record at (${w.x},${w.z}) missing from anchors`);
    for (const f of pose.flora) assert.ok(near(floraPos, f.x, f.z), `${s}: flora record at (${f.x},${f.z}) missing from anchors`);
    for (const l of pose.lanterns) assert.ok(near(lanternPos, l.x, l.z), `${s}: lantern record at (${l.x},${l.z}) missing from anchors`);
    // Batch-borne records: hexes and stones carry exact x/z instances.
    const hexInst = hexBatchOf(ctx)._instances;
    for (const h of pose.hexes) {
      assert.ok(near(hexInst.filter(Boolean).map((m) => ({ x: m.position.x, z: m.position.z })), h.x, h.z),
        `${s}: hex record at (${h.x},${h.z}) missing from hex batch`);
    }
    const stoneInst = stonesBatchOf(ctx)._instances;
    for (const st of pose.stones) {
      assert.ok(near(stoneInst.filter(Boolean).map((m) => ({ x: m.position.x, z: m.position.z })), st.x, st.z),
        `${s}: stone record at (${st.x},${st.z}) missing from stones batch`);
    }
    const foamInst = foamsBatchOf(ctx)._instances;
    for (const f of pose.foams) {
      assert.ok(near(foamInst.filter(Boolean).map((m) => ({ x: m.position.x, z: m.position.z })), f.x, f.z),
        `${s}: foam record at (${f.x},${f.z}) missing from foam batch`);
    }
  }
});

// ---------------------------------------------------------------------------
// 4. One peak, reshaped in place — no second summit cluster anywhere.
// ---------------------------------------------------------------------------
test("seasons: one peak only — tall hexes stay at PKX/PKZ, one summit vent each", () => {
  for (const s of SEASONS) {
    const { ctx, anchors } = buildSeason(s);
    let tallElsewhere = 0;
    for (const m of hexBatchOf(ctx)._instances) {
      if (!m) continue;
      const top = m.position.y + m.scale.y / 2;
      if (top <= 6.0) continue;
      if (Math.hypot(m.position.x - PK.x, m.position.z - PK.z) > 10.5) tallElsewhere++;
    }
    assert.equal(tallElsewhere, 0, `${s}: hex columns above y=6 found away from the peak (stacked second cone?)`);
    let summitVents = 0;
    for (let i = 0; i < anchors.vents.n; i++) {
      const v = anchors.vents[i];
      if (v.kind === "crater" && v.y > 7) summitVents++;
    }
    assert.equal(summitVents, 1, `${s}: expected exactly one summit crater vent, got ${summitVents}`);
  }
});

// ---------------------------------------------------------------------------
// 5. The review seam: ctx override > ?volcanoSeason= > product default.
// ---------------------------------------------------------------------------
test("seasons: seam resolves ctx override first, then URL, then default", () => {
  const hadLocation = "location" in globalThis;
  const savedLocation = globalThis.location;
  try {
    // URL seam alone.
    globalThis.location = { search: "?volcanoSeason=AUTUMN_OVERFLOW" };
    const urlBuild = buildSeason(null);
    const explicitAutumn = buildSeason("AUTUMN_OVERFLOW");
    assert.equal(snap(urlBuild.ctx, urlBuild.anchors), snap(explicitAutumn.ctx, explicitAutumn.anchors),
      "?volcanoSeason=AUTUMN_OVERFLOW must build the autumn still");
    // ctx override beats the URL.
    const ctxBuild = buildSeason("SPRING_RUNOFF");
    const explicitSpring = buildSeason("SPRING_RUNOFF");
    assert.equal(snap(ctxBuild.ctx, ctxBuild.anchors), snap(explicitSpring.ctx, explicitSpring.anchors),
      "ctx.volcanoSeason must win over the URL seam");
    assert.notEqual(snap(urlBuild.ctx, urlBuild.anchors), snap(ctxBuild.ctx, ctxBuild.anchors),
      "URL autumn and ctx spring must differ");
    // Invalid URL value falls back to the default (spring).
    globalThis.location = { search: "?volcanoSeason=NOT_A_SEASON" };
    const bogus = buildSeason(null);
    assert.equal(snap(bogus.ctx, bogus.anchors), snap(explicitSpring.ctx, explicitSpring.anchors),
      "invalid ?volcanoSeason must fall back to the product default");
    // Fragment is not a query.
    globalThis.location = { search: "#AUTUMN_OVERFLOW" };
    const frag = buildSeason(null);
    assert.equal(snap(frag.ctx, frag.anchors), snap(explicitSpring.ctx, explicitSpring.anchors),
      "a fragment must not select a season");
    // No location at all -> default.
    delete globalThis.location;
    const bare = buildSeason(null);
    assert.equal(snap(bare.ctx, bare.anchors), snap(explicitSpring.ctx, explicitSpring.anchors),
      "no seam input must build the product default (SPRING_RUNOFF)");
  } finally {
    if (hadLocation) globalThis.location = savedLocation;
    else delete globalThis.location;
  }
});

// ---------------------------------------------------------------------------
// 6. Determinism per season; all four stills distinct.
// ---------------------------------------------------------------------------
test("seasons: builds are deterministic per season and distinct across seasons", () => {
  const snaps = {};
  for (const s of SEASONS) {
    const r1 = buildSeason(s);
    const r2 = buildSeason(s);
    assert.equal(snap(r1.ctx, r1.anchors), snap(r2.ctx, r2.anchors), `${s}: build not deterministic`);
    snaps[s] = snap(r1.ctx, r1.anchors);
  }
  for (let i = 0; i < SEASONS.length; i++) {
    for (let j = i + 1; j < SEASONS.length; j++) {
      assert.notEqual(snaps[SEASONS[i]], snaps[SEASONS[j]],
        `${SEASONS[i]} and ${SEASONS[j]} stills must differ`);
    }
  }
});

// ---------------------------------------------------------------------------
// 7. Arena invariants hold for every still: capacities, bounds, clearing.
// ---------------------------------------------------------------------------
test("seasons: pools stay within capacity and clear of spawn in every still", () => {
  for (const s of SEASONS) {
    const { ctx, anchors } = buildSeason(s);
    for (const [name, cap] of Object.entries(CAPS)) {
      const p = anchors[name];
      assert.ok(p.n <= cap, `${s}: pool ${name}: ${p.n} exceeds capacity ${cap}`);
      for (let i = 0; i < p.n; i++) {
        const a = p[i];
        assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z), `${s}: pool ${name}[${i}] non-finite`);
        const halfTop = a.y + (a.sy || 0) / 2;
        if (halfTop <= 0.2) continue;
        assert.ok(!overlapsClearing(a.x, a.z, (a.sx || 0) / 2, (a.sz || 0) / 2),
          `${s}: pool ${name}[${i}] at (${a.x},${a.z}) intrudes into the spawn clearing`);
      }
    }
    for (const c of ctx.decorGroup.children) {
      if (!c.isInstancedMesh) continue;
      for (const m of c._instances) {
        if (!m || m.position.y + m.scale.y / 2 <= 0.2) continue;
        assert.ok(!overlapsClearing(m.position.x, m.position.z, m.scale.x / 2, m.scale.z / 2),
          `${s}: instanced mesh at (${m.position.x},${m.position.z}) intrudes into the spawn clearing`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 8. Season semantics that the epic calls out by name.
// ---------------------------------------------------------------------------
test("seasons: winter lights the named beacon sockets; other seasons keep them dark", () => {
  const sockets = seasonsMod.VOLCANO_BEACON_SOCKETS;
  for (const s of SEASONS) {
    const { anchors } = buildSeason(s);
    let lit = 0;
    for (const sk of sockets) {
      for (let i = 0; i < anchors.lanterns.n; i++) {
        const a = anchors.lanterns[i];
        if (Math.abs(a.x - sk.x) < 0.01 && Math.abs(a.z - sk.z) < 0.01) {
          lit++;
          if (s === "WINTER_CRUST") {
            assert.equal(a.kind, sk.line === "coast" ? "beacon" : "torch",
              `${s}: socket ${sk.name} kind mismatch`);
          }
        }
      }
    }
    if (s === "WINTER_CRUST") {
      assert.equal(lit, sockets.length, `winter must light every socket (${lit}/${sockets.length})`);
      const coast = sockets.filter((sk) => sk.line === "coast").length;
      assert.ok(coast >= 2, "coast beacon line present");
    } else {
      assert.equal(lit, 0, `${s}: beacon sockets must stay dark outside winter`);
    }
  }
});

test("seasons: spring steam gullies, autumn tongue, calm gap in every still", () => {
  for (const s of SEASONS) {
    const { ctx, anchors } = buildSeason(s);
    const pose = seasonsMod.volcanoPeakPose(s);
    // Gap: calm water anchors present, zero hot geometry inside the inlet.
    const gapWaters = [];
    for (let i = 0; i < anchors.waters.n; i++) {
      const a = anchors.waters[i];
      if (Math.hypot(a.x - pose.gap.x, a.z - pose.gap.z) <= pose.gap.r) gapWaters.push(a);
    }
    assert.ok(gapWaters.length >= 2, `${s}: the quiet water gap must carry calm sea anchors`);
    for (let i = 0; i < anchors.magma.n; i++) {
      const a = anchors.magma[i];
      assert.ok(Math.hypot(a.x - pose.gap.x, a.z - pose.gap.z) > pose.gap.r + 0.5,
        `${s}: hot geometry inside the quiet gap at (${a.x},${a.z})`);
    }
    // Fossil flow: every waypoint stone present in this still.
    const stoneInst = stonesBatchOf(ctx)._instances
      .filter(Boolean).map((m) => ({ x: m.position.x, z: m.position.z }));
    for (const w of seasonsMod.FOSSIL_SCAR.waypoints) {
      assert.ok(stoneInst.some((p) => Math.abs(p.x - w.x) < 0.01 && Math.abs(p.z - w.z) < 0.01),
        `${s}: fossil flow waypoint (${w.x},${w.z}) missing — the old flow must stay visible`);
    }
    // Spring: steam gullies on the west flank (near the peak — the far
    // smoking islet also sits west and north).
    if (s === "SPRING_RUNOFF") {
      let gullySteam = 0;
      for (let i = 0; i < anchors.vents.n; i++) {
        const v = anchors.vents[i];
        if (v.kind === "steam" && v.x < -26 && v.z < -16 && Math.hypot(v.x - PK.x, v.z - PK.z) < 8) gullySteam++;
      }
      assert.ok(gullySteam >= 3, `spring: expected >=3 west-flank steam gullies, got ${gullySteam}`);
    }
    // Autumn: the graded tongue rides the channel (many hot anchors on the cone).
    if (s === "AUTUMN_OVERFLOW") {
      const tongue = pose.magma.filter((m) => m.tag === "tongue");
      assert.ok(tongue.length >= 8, `autumn: tongue expected >=8 anchors, got ${tongue.length}`);
      let coneHeat = 0;
      for (let i = 0; i < anchors.magma.n; i++) {
        const a = anchors.magma[i];
        if (a.y > 2.5 && Math.hypot(a.x - PK.x, a.z - PK.z) < 9.5) coneHeat++;
      }
      assert.ok(coneHeat >= tongue.length, `autumn: tongue anchors missing from the built pool (${coneHeat})`);
    }
    // Winter: thinnest summit plume of the four (near the peak — the far
    // smoking islets also carry tall steam vents).
    if (s === "WINTER_CRUST") {
      let summit = null;
      for (let i = 0; i < anchors.vents.n; i++) {
        const v = anchors.vents[i];
        if (v.kind === "steam" && v.y > 8 && Math.hypot(v.x - PK.x, v.z - PK.z) < 5) summit = v;
      }
      assert.ok(summit, "winter: summit steam vent present");
      assert.ok(summit.sx <= 0.5, `winter: summit plume must be thinnest (sx=${summit.sx})`);
    }
  }
});

// ---------------------------------------------------------------------------
// 9. decor/index.js injects the registry (import-free decor contract).
// ---------------------------------------------------------------------------
test("seasons: buildThemeDecor injects volcanoSeasons for the VOLCANO lane", () => {
  const ctx = makeCtx(null);
  delete ctx.volcanoSeasons; // simulate a raw renderer ctx
  delete ctx.volcanoAnchors; // anchors are optional (va?.add guard)
  buildThemeDecor("VOLCANO", ctx);
  assert.ok(ctx.volcanoSeasons, "buildThemeDecor must inject the season registry");
  assert.ok(ctx.decorGroup.children.length >= 4, "VOLCANO build ran through the registry");
  // Unknown themes stay a no-op (no crash, nothing injected beyond ctx pass-through).
  buildThemeDecor("NOT_A_THEME", ctx);
  // The registry import is idempotent: an explicit ctx value wins.
  const ctx2 = makeCtx("WINTER_CRUST");
  const before = ctx2.volcanoSeasons;
  buildThemeDecor("VOLCANO", ctx2);
  assert.equal(ctx2.volcanoSeasons, before, "explicit ctx.volcanoSeasons must not be overwritten");
});

// ---------------------------------------------------------------------------
// 10. worm#189 (K3): the magma anchors carry the authored tag so the rig's
// live flow layer can tell the autumn tongue/delta from the crater glow and
// warm the summer head seam — the single-owner contract between decor and rig.
// ---------------------------------------------------------------------------
test("worm#189: magma anchors carry their authored kind tag for the rig flow layer", () => {
  // Autumn authors tongue+delta (the live flow replaces them); spring, summer
  // and winter author the head seam the rig warms under summer pressure.
  const seasons = [["AUTUMN_OVERFLOW", ["tongue", "delta"]], ["SUMMER_PRESSURE", ["head"]], ["SPRING_RUNOFF", ["head"]], ["WINTER_CRUST", ["head"]]];
  for (const [s, expected] of seasons) {
    const { anchors } = buildSeason(s);
    const pose = seasonsMod.volcanoPeakPose(s);
    const kinds = new Set();
    for (let i = 0; i < anchors.magma.n; i++) kinds.add(anchors.magma[i].kind);
    // Every authored tag must survive the wire record into the anchor.
    for (const m of pose.magma) {
      assert.ok(m.tag, `${s}: magma record without a tag at (${m.x},${m.z})`);
      assert.ok(kinds.has(m.tag), `${s}: tag "${m.tag}" missing from the built anchors`);
    }
    for (const tag of expected)
      assert.ok(kinds.has(tag), `${s}: the rig flow layer must be able to find kind:'${tag}' (got ${[...kinds].join(",")})`);
  }
});