// issue #251 (M2) — gingerbread residents of the Alpine Christmas village.
// issue #305 — dense crowd, fully edible, moving snowman.
import {
  residentRoster, residentGraph, PROPS, platformTrespassSpots,
  waterBlocked, corridorBlocked, buildingFootprints, obbOverlap,
} from "../decor/christmas.js";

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

// issue #305 — density: spawn multiple folk per roster node.
const DENSITY_MULT = 3;
const DENSITY_JITTER = 0.25;   // max offset from node center (reduced to keep on graph)
// issue #305 — fully edible: remove snack-lane gating, any walker is eatable.
const BITE_RADIUS = 0.75;
const BAKE_MIN = 6;            // bake-back respawn (seconds)
const BAKE_SPAN = 4;
const CRUMB_PER_SNACK = 12;
const CRUMB_MAX = 48;
const CRUMB_LIFE = 0.85;
const CRUMB_GRAVITY = 7.5;
// issue #305 — moving snowman.
const SNOWMAN_SPEED = 0.65;
const SNOWMAN_COUNT = 2;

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
 * @param {{box: any, scene: any, game: any, tmpColor: any,
 *   cx?: number, cz?: number,
 *   reducedMotion?: () => boolean,
 *   onSnack?: ((f: any) => void) | null,
 *   anchors?: any}} ctx
 */
export function createChristmasFolk(THREE, ctx) {
  const {
    box, scene, game, tmpColor,
    cx = 10.5, cz = 7.5,
    reducedMotion = () => false,
    onSnack = null,
    anchors = null,
  } = ctx;
  const roster = residentRoster();
  const graph = residentGraph();
  const spots = platformTrespassSpots();
  const IDENTITY_Q = new THREE.Quaternion();

  let src = "arena";
  let liveWalkerAnchors = [];
  let livePondAnchors = [];
  let liveWalkerCount = 0;
  let liveSkaterCount = 0;

  const variants = new Map();
  let maxBoxes = 0;
  const kinds = new Set(roster.walkers.map((w) => w.kind));
  kinds.add("skateRed");
  kinds.add("snowman");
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

  // issue #305 — density: spawn DENSITY_MULT folk per roster walker.
  const WALKERS = roster.walkers.length * DENSITY_MULT;
  const SKATERS = roster.skaters.length;
  const SNOWMEN = SNOWMAN_COUNT;
  const MAX = (WALKERS + SKATERS + SNOWMEN) * maxBoxes + CRUMB_MAX;

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.85, metalness: 0.02, fog: false,
  });
  const mesh = new THREE.InstancedMesh(box, mat, MAX);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.name = "xmas-residents";
  scene.add(mesh);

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
  const qCrumb = new THREE.Quaternion();
  const qCrumb2 = new THREE.Quaternion();
  const crumbM = new THREE.Matrix4();
  const crumbScl = new THREE.Vector3();
  const AXIS_X = new THREE.Vector3(1, 0, 0);
  const AXIS_Y = new THREE.Vector3(0, 1, 0);

  const crumbs = [];
  for (let i = 0; i < CRUMB_MAX; i++) {
    crumbs.push({
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
      rot: 0, spin: 0, size: 0.06, life: 0, max: 1, color: "#b5793f",
    });
  }
  let crumbCursor = 0;
  let liveCrumbs = 0;

  let snacks = 0;
  let prevHeadX = 0, prevHeadZ = 0, havePrevHead = false;
  let lastTs = 0;
  const headNow = { x: 0, z: 0 };

  const doorNodes = [];
  const hauntNodes = [];
  graph.nodes.forEach((n, i) => {
    if (n.kind === "door") doorNodes.push(i);
    else if (n.kind !== "lane") hauntNodes.push(i);
  });

  function planTrip(f) {
    const hops = TRIP_MIN_HOPS + ((f.rndPick() * (TRIP_MAX_HOPS - TRIP_MIN_HOPS + 1)) | 0);
    const path = routeBetween(graph, f.node, f.last);
    if (path && path.length >= 2 && hops >= 2) {
      return path;
    }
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

  function idleFor(nodeIdx) {
    return IDLE_MIN + ((nodeIdx * 37) % 100) / 100 * IDLE_SPAN;
  }

  // Density jitter must never land a folk in water, on the railway, or inside
  // a wall. Try a few offsets and fall back to the node centre, which is
  // walkable by construction. Keeps the crowd spread without breaking the
  // ground invariant that issue #251 established.
  const FOOTPRINTS = buildingFootprints();
  const probeBox = { x: 0, z: 0, hx: 0.18, hz: 0.18, deg: 0 };
  function blockedAt(x, z) {
    if (waterBlocked(x, z)) return true;
    if (corridorBlocked(x, z, 0.18)) return true;
    probeBox.x = x; probeBox.z = z;
    for (const fp of FOOTPRINTS) if (obbOverlap(fp, probeBox)) return true;
    return false;
  }
  function walkableSpot(node, rnd) {
    for (let tries = 0; tries < 8; tries++) {
      const jx = (rnd() * 2 - 1) * DENSITY_JITTER;
      const jz = (rnd() * 2 - 1) * DENSITY_JITTER;
      if (!blockedAt(node.x + jx, node.z + jz)) return [node.x + jx, node.z + jz];
    }
    return [node.x, node.z];
  }

  // issue #305 — density: spawn DENSITY_MULT folk per roster node with
  // deterministic jittered offsets so they do not overlap into one blob.
  function makeWalker(rec, i) {
    const copyIdx = i % roster.walkers.length;
    const cloneIdx = (i / roster.walkers.length) | 0;
    const rnd = mulberry32(0x2501 + copyIdx * 2654435761 + cloneIdx * 7919);
    const start = (rnd() * graph.nodes.length) | 0;
    const n = graph.nodes[start];
    const [sx, sz] = walkableSpot(n, rnd);
    return {
      kind: rec.kind, s: rec.s,
      parts: variants.get(rec.kind) || variants.get("gingerRed"),
      x: sx, z: sz,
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

  // issue #305 — moving snowman: slower, heavier wanderer.
  function makeSnowman(i) {
    const rnd = mulberry32(0x5f2e + 0x305 + i * 104729);
    const start = (rnd() * graph.nodes.length) | 0;
    return {
      kind: "snowman", s: 1.0, parts: variants.get("snowman"),
      x: graph.nodes[start].x, z: graph.nodes[start].z,
      node: start, last: start, path: [],
      phase: "idle",
      idle: IDLE_MIN + rnd() * IDLE_SPAN,
      gait: rnd(),
      yaw: (rnd() * 2 - 1) * Math.PI,
      moving: false,
      snowman: true,
      rndPick: mulberry32(0xdead ^ (i * 340837)),
    };
  }

  const folk = [];
  for (let i = 0; i < WALKERS; i++) folk.push(makeWalker(roster.walkers[i % roster.walkers.length], i));
  for (let i = 0; i < SKATERS; i++) folk.push(makeSkater(roster.skaters[i], i));
  for (let i = 0; i < SNOWMEN; i++) folk.push(makeSnowman(i));

  let base = 0;
  for (const f of folk) { f.base = base; base += f.parts.length; }

  // The crowd must be independent of the worm (issue #305). Two ways it was
  // not: a streamed-window rebuild re-homed every figure onto a different
  // building (a 14u mean teleport that reads as the village blinking), and a
  // window that momentarily holds no village blanked all 135 residents, who
  // then popped back. Both fire on worm death, because death resets the world
  // and the window re-collects.
  let anchorSig = -1;

  // Order-independent: the same village re-collected in a different order
  // must NOT look like a different village. The old signature keyed on the
  // first anchor, so a re-order re-homed everyone.
  function anchorSignature(list) {
    let sum = list.length;
    let mix = 0;
    for (const a of list) {
      const qx = Math.round(a.x * 8), qz = Math.round(a.z * 8);
      sum += qx * 31 + qz * 17;
      mix ^= Math.imul(qx + 1, 2654435761) ^ Math.imul(qz + 1, 40503);
    }
    return Math.imul(sum, 1000003) + mix;
  }

  function villageBounds(list) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const a of list) {
      if (a.x < minX) minX = a.x;
      if (a.x > maxX) maxX = a.x;
      if (a.z < minZ) minZ = a.z;
      if (a.z > maxZ) maxZ = a.z;
    }
    return { minX, maxX, minZ, maxZ };
  }

  // Folk were placed at `anchor + small jitter`, which glued every resident
  // to one building and left the whole crowd 6-27u from the worm with none
  // ever in bite range. Spreading them across the village square instead
  // makes them residents of the place rather than decorations on a wall.
  const VILLAGE_PAD = 4.5;

  function spreadSpot(bounds, rnd) {
    const x0 = bounds.minX - VILLAGE_PAD, x1 = bounds.maxX + VILLAGE_PAD;
    const z0 = bounds.minZ - VILLAGE_PAD, z1 = bounds.maxZ + VILLAGE_PAD;
    for (let tries = 0; tries < 12; tries++) {
      const x = x0 + rnd() * (x1 - x0);
      const z = z0 + rnd() * (z1 - z0);
      if (!blockedAt(x, z)) return [x, z];
    }
    return null;
  }

  function outsideVillage(f, bounds) {
    return f.x < bounds.minX - VILLAGE_PAD * 2 || f.x > bounds.maxX + VILLAGE_PAD * 2
      || f.z < bounds.minZ - VILLAGE_PAD * 2 || f.z > bounds.maxZ + VILLAGE_PAD * 2;
  }

  function bindLiveAnchors() {
    liveWalkerAnchors.length = 0;
    livePondAnchors.length = 0;
    if (!anchors) return;

    const ch = anchors.chalets;
    const st = anchors.stalls;
    if (ch) for (let i = 0; i < ch.n; i++) liveWalkerAnchors.push(ch[i]);
    if (st) for (let i = 0; i < st.n; i++) liveWalkerAnchors.push(st[i]);

    const pd = anchors.ponds;
    if (pd) for (let i = 0; i < pd.n; i++) livePondAnchors.push(pd[i]);

    // A window with no village in it is transient, not an instruction to
    // erase the crowd. Keep everyone standing where they are.
    if (liveWalkerAnchors.length === 0) return;

    const n = liveWalkerAnchors.length;
    const bounds = villageBounds(liveWalkerAnchors);
    const sig = anchorSignature(liveWalkerAnchors);
    const firstBind = anchorSig === -1;
    if (sig === anchorSig) return;
    anchorSig = sig;
    liveWalkerCount = WALKERS;

    for (let i = 0; i < WALKERS; i++) {
      const f = folk[i];
      if (f.skating) continue;
      // On a later village change, only re-home figures that are actually
      // stranded (in a wall/water now, or left behind outside the new
      // bounds). Everyone else keeps mid-stride, so the crowd never jumps.
      if (!firstBind && !blockedAt(f.x, f.z) && !outsideVillage(f, bounds)) continue;
      const rnd = mulberry32(0x305 + i * 2654435761);
      const spot = spreadSpot(bounds, rnd);
      if (spot) { f.x = spot[0]; f.z = spot[1]; }
      f.node = 0; f.last = 0; f.path = [];
    }

    // Snowmen roam the live village too, spread across it rather than
    // parked on one chalet.
    for (let s = 0; s < SNOWMEN; s++) {
      const sm = folk[WALKERS + SKATERS + s];
      if (!sm || !sm.snowman) continue;
      if (!firstBind && !blockedAt(sm.x, sm.z) && !outsideVillage(sm, bounds)) continue;
      const rnd = mulberry32(0x5f2e + 0x305 + s * 104729);
      const spot = spreadSpot(bounds, rnd);
      if (spot) { sm.x = spot[0]; sm.z = spot[1]; }
      sm.node = 0; sm.last = 0; sm.path = [];
    }

    if (livePondAnchors.length === 0) return;
    liveSkaterCount = Math.min(SKATERS, livePondAnchors.length);
    for (let i = 0; i < SKATERS; i++) {
      const f = folk[WALKERS + i];
      if (i < liveSkaterCount) {
        const a = livePondAnchors[i % livePondAnchors.length];
        f.pondX = a.x;
        f.pondZ = a.z;
        f.pondW = a.w || 6.0;
        f.pondD = a.d || 3.0;
      }
    }
  }

  function advanceToward(f, tx, tz, dt) {
    const dx = tx - f.x, dz = tz - f.z;
    const d = Math.hypot(dx, dz);
    if (d <= ARRIVE) { f.x = tx; f.z = tz; return true; }
    const step = Math.min(d, WALK_SPEED * dt);
    f.x += (dx / d) * step;
    f.z += (dz / d) * step;
    f.yaw += angleDelta(f.yaw, Math.atan2(dx, dz)) * Math.min(1, TURN_RATE * dt);
    f.gait = (f.gait + dt * 2.15) % 1;
    f.moving = true;
    return false;
  }

  function stepWalker(f, dt, head) {
    if (f.phase === "eaten") { f.moving = false; return; }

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
    if (advanceToward(f, t.x, t.z, dt)) {
      f.node = targetIdx;
      f.last = f.path[f.path.length - 1];
      f.path.shift();
      if (!f.path.length) {
        f.phase = "idle";
        f.idle = idleFor(f.node);
        f.moving = false;
      }
    }
  }

  function stepSkater(f, dt) {
    f.u += SKATE_SPEED * dt * f.dir;
    const c = (src === "sandbox" && f.pondX !== undefined)
      ? { x: f.pondX, z: f.pondZ }
      : roster.pond;
    f.x = c.x + Math.sin(f.u) * f.rx;
    f.z = c.z + Math.sin(f.u * 2) * f.rz;
    const vx = Math.cos(f.u) * f.rx;
    const vz = 2 * Math.cos(f.u * 2) * f.rz;
    const sp = Math.hypot(vx, vz) || 1;
    f.yaw = Math.atan2(vx * f.dir, vz * f.dir);
    const ax = -Math.sin(f.u) * f.rx;
    const az = -4 * Math.sin(f.u * 2) * f.rz;
    const lateral = (ax * (vz / sp) - az * (vx / sp)) * f.dir;
    f.lean = Math.max(-LEAN_MAX, Math.min(LEAN_MAX, lateral * LEAN_GAIN));
  }

  // issue #305 — moving snowman: slow wander, no graph routing, just drift.
  function stepSnowman(f, dt) {
    if (f.phase === "idle") {
      f.moving = false;
      f.idle -= dt;
      if (f.idle > 0) return;
      const a = f.rndPick() * Math.PI * 2;
      f.tx = f.x + Math.cos(a) * 3.0;
      f.tz = f.z + Math.sin(a) * 3.0;
      f.phase = "walk";
      f.idle = 2.0 + f.rndPick() * 3.0;
      return;
    }
    if (f.phase === "walk") {
      const dx = f.tx - f.x, dz = f.tz - f.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.3) {
        f.phase = "idle";
        f.idle = 3.0 + f.rndPick() * 4.0;
        f.moving = false;
        return;
      }
      const step = Math.min(d, SNOWMAN_SPEED * dt);
      f.x += (dx / d) * step;
      f.z += (dz / d) * step;
      f.yaw += angleDelta(f.yaw, Math.atan2(dx, dz)) * Math.min(1, TURN_RATE * 0.5 * dt);
      f.gait = (f.gait + dt * 1.2) % 1;
      f.moving = true;
    }
  }

  function wormHeadWorld() {
    const h = game.worm && game.worm[0];
    if (!h || typeof h.x !== "number" || typeof h.y !== "number") return null;
    headNow.x = h.x - cx;
    headNow.z = h.y - cz;
    return headNow;
  }

  function eatFolk(f, t) {
    f.eaten = true;
    f.moving = false;
    f.phase = "eaten";
    f.bakeAt = t + BAKE_MIN + f.rndPick() * BAKE_SPAN;
    snacks++;
    spawnCrumbs(f);
    if (onSnack) onSnack(f);
  }

  function reviveFolk(f) {
    const pool = doorNodes.length ? doorNodes : [0];
    const at = pool[(f.rndPick() * pool.length) | 0];
    const n = graph.nodes[at];
    f.x = n.x; f.z = n.z;
    f.node = at; f.last = at; f.path = [];
    f.phase = "idle";
    f.idle = idleFor(at);
    f.eaten = false;
    f.bakeAt = 0;
  }

  function spawnCrumbs(f) {
    if (reducedMotion()) return;
    const colors = f.parts.map((p) => p.color);
    for (let k = 0; k < CRUMB_PER_SNACK; k++) {
      const c = crumbs[crumbCursor];
      crumbCursor = (crumbCursor + 1) % CRUMB_MAX;
      if (c.life > 0) liveCrumbs--;
      const a = f.rndPick() * Math.PI * 2;
      const sp = 0.8 + f.rndPick() * 1.7;
      c.x = f.x + (f.rndPick() - 0.5) * 0.22;
      c.y = 0.22 + f.rndPick() * 0.5;
      c.z = f.z + (f.rndPick() - 0.5) * 0.22;
      c.vx = Math.cos(a) * sp;
      c.vz = Math.sin(a) * sp;
      c.vy = 1.5 + f.rndPick() * 2.4;
      c.rot = f.rndPick() * Math.PI * 2;
      c.spin = (f.rndPick() - 0.5) * 11;
      c.size = (0.045 + f.rndPick() * 0.07) * f.s;
      c.max = CRUMB_LIFE * (0.7 + f.rndPick() * 0.6);
      c.life = c.max;
      c.color = colors[(f.rndPick() * colors.length) | 0] || "#b5793f";
      liveCrumbs++;
    }
  }

  function stepCrumbs(dt) {
    if (!liveCrumbs) return;
    let alive = 0;
    for (const c of crumbs) {
      if (c.life <= 0) continue;
      c.life -= dt;
      if (c.life <= 0) continue;
      c.vy -= CRUMB_GRAVITY * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.rot += c.spin * dt;
      if (c.y < 0.03) { c.y = 0.03; c.vy = Math.abs(c.vy) * 0.28; c.vx *= 0.6; c.vz *= 0.6; }
      alive++;
    }
    liveCrumbs = alive;
  }

  function writeCrumbs(startIdx) {
    let i = startIdx;
    if (!liveCrumbs) return i;
    for (const c of crumbs) {
      if (c.life <= 0) continue;
      const fade = 0.35 + 0.65 * Math.max(0, c.life / c.max);
      const s = c.size * fade;
      pos.set(c.x, c.y, c.z);
      crumbScl.set(s, s, s);
      qCrumb.setFromAxisAngle(AXIS_Y, c.rot);
      qCrumb2.setFromAxisAngle(AXIS_X, c.rot * 0.7);
      qCrumb.multiply(qCrumb2);
      crumbM.compose(pos, qCrumb, crumbScl);
      mesh.setMatrixAt(i, crumbM);
      mesh.setColorAt(i, tmpColor.set(c.color));
      i++;
    }
    return i;
  }

  function stepRig(dt, t, head) {
    for (const f of folk) {
      if (f.eaten && t >= f.bakeAt) reviveFolk(f);
    }

    if (head) {
      const r2 = BITE_RADIUS * BITE_RADIUS;
      for (const f of folk) {
        if (f.eaten || f.skating) continue;
        const dx = f.x - head.x, dz = f.z - head.z;
        const d2 = dx * dx + dz * dz;
        // issue #305 — fully edible: any walker in bite radius is eaten.
        if (d2 <= r2) { eatFolk(f, t); continue; }
      }
    }
  }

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
      for (const c of crumbs) c.life = 0;
      liveCrumbs = 0;
      havePrevHead = false;
      return;
    }
    lastTs = ts;

    if (game.sandbox) {
      bindLiveAnchors();
      src = (liveWalkerCount > 0 || liveSkaterCount > 0) ? "sandbox" : "off";
    } else {
      src = "arena";
    }

    const head = wormHeadWorld();
    stepRig(dt, ts / 1000, head);
    let i = 0;
    for (let fi = 0; fi < folk.length; fi++) {
      const f = folk[fi];
      if (f.eaten) continue;

      if (src === "sandbox") {
        if (f.skating && fi >= WALKERS && fi - WALKERS >= liveSkaterCount) continue;
        // Snowmen roam the live village now, so they are not subject to the
        // walker-count cull (issue #305).
        if (!f.snowman && fi >= liveWalkerCount) continue;
      }

      f.base = i;
      if (f.skating) {
        stepSkater(f, dt);
        const bob = 0.02 + Math.sin(f.u * 2) * 0.006;
        i = writeFigure(f, i, bob, f.lean, 0, 0);
      } else if (f.snowman) {
        stepSnowman(f, dt);
        if (f.moving) {
          const g = f.gait * Math.PI * 2;
          const swing = Math.sin(g) * 0.08;
          const bob = 0.02 + Math.abs(Math.sin(g)) * 0.02;
          const roll = Math.sin(g) * 0.02;
          i = writeFigure(f, i, bob, roll, swing, 0);
        } else {
          const br = Math.sin(ts * 1.2 + f.gait * 6.28) * 0.008;
          i = writeFigure(f, i, 0.02 + br, 0, 0, 0);
        }
      } else {
        stepWalker(f, dt, head);
        if (f.moving) {
          const g = f.gait * Math.PI * 2;
          const swing = Math.sin(g) * 0.15;
          const lift = Math.max(0, Math.sin(g)) * 0.045;
          const bob = 0.02 + Math.abs(Math.sin(g)) * 0.035;
          const roll = Math.sin(g) * 0.045;
          i = writeFigure(f, i, bob, roll, swing, lift);
        } else {
          const br = Math.sin(ts * 1.7 + f.gait * 6.28) * 0.012;
          const shift = Math.sin(ts * 0.55 + f.gait * 3.1) * 0.03;
          i = writeFigure(f, i, 0.02 + br, shift, 0, 0);
        }
      }
    }
    stepCrumbs(dt);
    i = writeCrumbs(i);
    mesh.count = i;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    if (head) { prevHeadX = head.x; prevHeadZ = head.z; havePrevHead = true; }
    else havePrevHead = false;
  }

  function debug() {
    let moving = 0, idle = 0, skating = 0, eaten = 0, snowmen = 0;
    for (const f of folk) {
      if (f.eaten) eaten++;
      if (f.snowman) snowmen++;
      if (f.skating) skating++;
      else if (f.moving) moving++;
      else if (!f.eaten) idle++;
    }
    return {
      theme: game.env.theme,
      src,
      instances: mesh.count,
      walkers: WALKERS,
      skaters: SKATERS,
      snowmen: SNOWMEN,
      liveWalkers: liveWalkerCount,
      liveSkaters: liveSkaterCount,
      moving,
      idle,
      skating,
      eaten,
      snacks,
      crumbs: liveCrumbs,
      positions: folk.map((f) => [Math.round(f.x * 100) / 100, Math.round(f.z * 100) / 100]),
    };
  }

  return {
    update,
    debug,
    mats: [mat],
    mesh,
    state: { folk, graph, spots, walkers: WALKERS, skaters: SKATERS,
      get src() { return src; },
      get liveWalkers() { return liveWalkerCount; },
      get liveSkaters() { return liveSkaterCount; } },
  };
}