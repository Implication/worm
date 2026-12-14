// issue #251 (M2) — gingerbread residents of the Alpine Christmas village.
//
// The folk were authored as static crowd props standing in ranks around the
// market square. Dusk's intent for them is different: they are the
// residents of the spot, so they should be going about it — coming out of
// a front door, crossing to a stall, loitering at the pond, waiting at
// the station. This rig replaces the baked copies with pooled instances
// that walk the village graph `residentRoster()` hands over.
//
// Patterns followed (ui/src/rigs/garden.js, volcano.js):
//   - every InstancedMesh is allocated once at construction
//   - update() is allocation-free and driven by elapsed time
//   - self-gating: count drops to 0 the moment the theme is not CHRISTMAS,
//     so there is no cross-theme residue to clean up later
import { residentRoster, residentGraph, PROPS } from "../decor/christmas.js";

const WALK_SPEED = 1.15;        // units/sec — a stroll, not a march
const ARRIVE = 0.24;            // how close counts as "reached the node"
const IDLE_MIN = 1.6;           // seconds spent standing at a node
const IDLE_SPAN = 4.6;
const TURN_RATE = 7.0;          // yaw smoothing, rad/sec-ish
const TRIP_MIN_HOPS = 3;        // never pick the next tile over
const TRIP_MAX_HOPS = 9;
const SKATE_SPEED = 0.62;       // figure-8 angular rate
const LEAN_GAIN = 0.055;        // how hard a skater lays into the curve
const LEAN_MAX = 0.34;

/** Deterministic PRNG so a given seed replays the same village life. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Shortest way from `a` to `b` around obstacles, as a node index chain. */
function routeBetween(graph, from, to) {
  const n = graph.nodes.length;
  const seen = new Int32Array(n).fill(0);
  const parent = new Int32Array(n).fill(-1);
  const queue = [from];
  seen[from] = 1;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    if (cur === to) break;
    for (const nxt of graph.adj[cur]) {
      if (!seen[nxt]) { seen[nxt] = 1; parent[nxt] = cur; queue.push(nxt); }
    }
  }
  const path = [];
  for (let cur = to; cur !== -1 && cur !== from; cur = parent[cur]) path.push(cur);
  path.reverse();
  return path;
}

/** Wrap-aware shortest angular delta. */
function angleDelta(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * @param {any} THREE
 * @param {{box: any, scene: any, game: any, tmpColor: any}} ctx
 */
export function createChristmasFolk(THREE, ctx) {
  const { box, scene, game, tmpColor } = ctx;
  const roster = residentRoster();
  const graph = residentGraph();
  const IDENTITY_Q = new THREE.Quaternion();

  // ---- Per-variant local box transforms ------------------------------
  // A gingerbread figure is ~18 authored boxes. Legs are boxes 0 and 1
  // (left at x<0, right at x>0) and are the only parts that animate
  // independently; everything else rides rigid with the body. Local
  // matrices stay in authored space — the per-resident scale is applied by
  // the figure matrix, not baked in here.
  const variants = new Map();
  let maxBoxes = 0;
  const kinds = new Set(roster.walkers.map((w) => w.kind));
  kinds.add("skateRed");
  for (const kind of kinds) {
    const tmpl = PROPS[kind];
    if (!tmpl) continue;
    const parts = tmpl.map((b, i) => {
      const sv = new THREE.Vector3(b.sx, b.sy, b.sz);
      return {
        x: b.x, y: b.y + b.sy / 2, z: b.z, sv,
        m: new THREE.Matrix4().compose(
          new THREE.Vector3(b.x, b.y + b.sy / 2, b.z), IDENTITY_Q, sv),
        leg: i === 0 ? 1 : i === 1 ? -1 : 0,
        color: b.c,
      };
    });
    variants.set(kind, parts);
    if (parts.length > maxBoxes) maxBoxes = parts.length;
  }

  const WALKERS = roster.walkers.length;
  const SKATERS = roster.skaters.length;
  const MAX = (WALKERS + SKATERS) * maxBoxes;

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.85, metalness: 0.02, fog: false,
  });
  const mesh = new THREE.InstancedMesh(box, mat, MAX);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.name = "xmas-residents";
  scene.add(mesh);

  // ---- Scratch (allocated once; update() must not allocate) ----------
  const UP = new THREE.Vector3(0, 1, 0);
  const LOCAL_Z = new THREE.Vector3(0, 0, 1);
  const qYaw = new THREE.Quaternion();
  const qRoll = new THREE.Quaternion();
  const figM = new THREE.Matrix4();
  const localM = new THREE.Matrix4();
  const outM = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const legPos = new THREE.Vector3();

  const doorNodes = [];
  const hauntNodes = [];
  graph.nodes.forEach((n, i) => {
    if (n.kind === "door") doorNodes.push(i);
    else if (n.kind !== "lane") hauntNodes.push(i);
  });

  /**
   * Pick somewhere worth going. A resident who only ever picks the tile
   * directly beside them shuffles in place; picking a destination several
   * hops away, and biasing it toward a door or a haunt, is what makes the
   * crowd read as people with places to be.
   */
  function planTrip(f) {
    const hops = TRIP_MIN_HOPS + ((f.rndPick() * (TRIP_MAX_HOPS - TRIP_MIN_HOPS + 1)) | 0);
    const path = routeBetween(graph, f.node, f.last);
    if (path && path.length >= 2 && hops >= 2) {
      // Long route available: keep the whole thing.
      return path;
    }
    // Otherwise aim at a meaningful node and walk as far along that route
    // as the graph allows.
    const pool = f.rndPick() < 0.45 && doorNodes.length
      ? doorNodes
      : (f.rndPick() < 0.5 && hauntNodes.length ? hauntNodes : null);
    if (pool) {
      const to = pool[(f.rndPick() * pool.length) | 0];
      if (to !== f.node) {
        const p = routeBetween(graph, f.node, to);
        if (p.length) return p;
      }
    }
    const adj = graph.adj[f.node];
    return adj.length ? [adj[(f.rndPick() * adj.length) | 0]] : null;
  }

  /** Deterministic dwell time so a seeded run replays identically. */
  function idleFor(nodeIdx) {
    return IDLE_MIN + ((nodeIdx * 37) % 100) / 100 * IDLE_SPAN;
  }

  function makeWalker(rec, i) {
    const rnd = mulberry32(0x2501 + i * 2654435761);
    const start = (rnd() * graph.nodes.length) | 0;
    return {
      kind: rec.kind, s: rec.s,
      parts: variants.get(rec.kind) || variants.get("gingerRed"),
      x: graph.nodes[start].x, z: graph.nodes[start].z,
      node: start, last: start, path: [],
      phase: rnd() < 0.45 ? "idle" : "walk",
      idle: IDLE_MIN + rnd() * IDLE_SPAN,
      gait: rnd(),
      yaw: (rnd() * 2 - 1) * Math.PI,
      moving: false,
      rndPick: mulberry32(0x9e3779b1 ^ (i * 2246822519)),
    };
  }

  function makeSkater(rec, i) {
    const rnd = mulberry32(0x5f2e + i * 40503);
    const pond = roster.pond;
    return {
      kind: "skateRed", s: rec.s, parts: variants.get("skateRed"),
      u: rnd() * Math.PI * 2,
      dir: rnd() < 0.5 ? 1 : -1,
      rx: Math.min(pond.w / 2 - 1.0, 2.2) * (0.55 + (i % 3) * 0.18),
      rz: Math.min(pond.d / 2 - 0.55, 1.05) * (0.6 + ((i + 1) % 3) * 0.16),
      x: pond.x, z: pond.z, yaw: 0, lean: 0,
      skating: true,
    };
  }

  /** @type {any[]} */
  const folk = [];
  for (let i = 0; i < WALKERS; i++) folk.push(makeWalker(roster.walkers[i], i));
  for (let i = 0; i < SKATERS; i++) folk.push(makeSkater(roster.skaters[i], i));

  // Variants differ in box count, so each resident needs its own recorded
  // slice of the instance buffer rather than a stride multiplication.
  let base = 0;
  for (const f of folk) { f.base = base; base += f.parts.length; }

  // ---- Stepping ------------------------------------------------------
  function stepWalker(f, dt) {
    if (f.phase === "idle") {
      f.moving = false;
      f.idle -= dt;
      if (f.idle > 0) return;
      const path = planTrip(f);
      if (path && path.length) { f.path = path; f.phase = "walk"; }
      else f.idle = idleFor(f.node);
      return;
    }
    if (!f.path.length) {
      f.phase = "idle";
      f.idle = idleFor(f.node);
      f.moving = false;
      return;
    }
    const targetIdx = f.path[0];
    const t = graph.nodes[targetIdx];
    const dx = t.x - f.x, dz = t.z - f.z;
    const d = Math.hypot(dx, dz);
    if (d <= ARRIVE) {
      f.x = t.x; f.z = t.z; f.node = targetIdx;
      f.last = f.path[f.path.length - 1];
      f.path.shift();
      if (!f.path.length) {
        f.phase = "idle";
        f.idle = idleFor(f.node);
        f.moving = false;
      }
      return;
    }
    const step = Math.min(d, WALK_SPEED * dt);
    f.x += (dx / d) * step;
    f.z += (dz / d) * step;
    // Ease into the turn rather than snapping at every corner.
    f.yaw += angleDelta(f.yaw, Math.atan2(dx, dz)) * Math.min(1, TURN_RATE * dt);
    f.gait = (f.gait + dt * 2.15) % 1;
    f.moving = true;
  }

  function stepSkater(f, dt) {
    f.u += SKATE_SPEED * dt * f.dir;
    const c = roster.pond;
    f.x = c.x + Math.sin(f.u) * f.rx;
    f.z = c.z + Math.sin(f.u * 2) * f.rz;
    const vx = Math.cos(f.u) * f.rx;
    const vz = 2 * Math.cos(f.u * 2) * f.rz;
    const sp = Math.hypot(vx, vz) || 1;
    f.yaw = Math.atan2(vx * f.dir, vz * f.dir);
    // Lay into the curve: lateral acceleration is the component of the
    // second derivative perpendicular to the velocity.
    const ax = -Math.sin(f.u) * f.rx;
    const az = -4 * Math.sin(f.u * 2) * f.rz;
    const lateral = (ax * (vz / sp) - az * (vx / sp)) * f.dir;
    f.lean = Math.max(-LEAN_MAX, Math.min(LEAN_MAX, lateral * LEAN_GAIN));
  }

  // ---- Writing -------------------------------------------------------
  function writeFigure(f, startIdx, bob, roll, swing, lift) {
    pos.set(f.x, bob, f.z);
    scl.setScalar(f.s);
    qYaw.setFromAxisAngle(UP, f.yaw);
    qRoll.setFromAxisAngle(LOCAL_Z, roll);
    qYaw.multiply(qRoll);
    figM.compose(pos, qYaw, scl);
    let i = startIdx;
    for (const p of f.parts) {
      if (p.leg) {
        legPos.set(p.x, p.y + lift * p.leg, p.z + swing * p.leg);
        localM.compose(legPos, IDENTITY_Q, p.sv);
      } else {
        localM.copy(p.m);
      }
      outM.multiplyMatrices(figM, localM);
      mesh.setMatrixAt(i, outM);
      mesh.setColorAt(i, tmpColor.set(p.color));
      i++;
    }
    return i;
  }

  function update(dt, ts) {
    if (game.env.theme !== "CHRISTMAS") {
      if (mesh.count !== 0) mesh.count = 0;
      return;
    }
    let i = 0;
    for (const f of folk) {
      if (f.skating) {
        stepSkater(f, dt);
        // A glide, not a bounce: a hair of vertical travel, timed to the stroke.
        const bob = 0.02 + Math.sin(f.u * 2) * 0.006;
        i = writeFigure(f, i, bob, f.lean, 0, 0);
      } else {
        stepWalker(f, dt);
        if (f.moving) {
          const g = f.gait * Math.PI * 2;
          const swing = Math.sin(g) * 0.15;
          const lift = Math.max(0, Math.sin(g)) * 0.045;
          const bob = 0.02 + Math.abs(Math.sin(g)) * 0.035;
          const roll = Math.sin(g) * 0.045;
          i = writeFigure(f, i, bob, roll, swing, lift);
        } else {
          // Standing: breathing and a slow weight shift, never frozen stiff.
          const br = Math.sin(ts * 1.7 + f.gait * 6.28) * 0.012;
          const shift = Math.sin(ts * 0.55 + f.gait * 3.1) * 0.03;
          i = writeFigure(f, i, 0.02 + br, shift, 0, 0);
        }
      }
    }
    mesh.count = i;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /** Compact live state for the headless harness (cf. __cloudDebug). */
  function debug() {
    let moving = 0, idle = 0, skating = 0;
    for (const f of folk) {
      if (f.skating) skating++;
      else if (f.moving) moving++;
      else idle++;
    }
    return {
      theme: game.env.theme,
      instances: mesh.count,
      walkers: WALKERS,
      skaters: SKATERS,
      moving,
      idle,
      skating,
      positions: folk.map((f) => [Math.round(f.x * 100) / 100, Math.round(f.z * 100) / 100]),
    };
  }

  return {
    update,
    debug,
    mats: [mat],
    mesh,
    state: { folk, graph, walkers: WALKERS, skaters: SKATERS },
  };
}
