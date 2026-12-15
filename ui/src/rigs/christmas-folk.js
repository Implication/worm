// issue #251 (M2) — gingerbread residents of the Alpine Christmas village.
import { residentRoster, residentGraph, PROPS, platformTrespassSpots } from "../decor/christmas.js";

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

// ---- Snack lane (issue #289) -----------------------------------------
// Once in a while a figure leaves the street and steps onto the worm's own
// ground, lingers obliviously, and walks back out — unless the worm gets
// there first. Tuned for "rare enough to be a treat": on a long display
// run you see one or two of these, not a cull.
//
// Deliberately silent. The eat SFX is golden-locked by
// test/audio-golden.test.mjs, so a crunch here is a change to the worm's
// sound and needs Dusk's sign-off, not a drive-by.
const TRESPASS_FIRST = 14;        // seconds after load before the first one strays
const TRESPASS_EVERY = 42;        // seconds between attempts
const TRESPASS_SPAN = 34;
const TRESPASS_MAX_LIVE = 2;      // never more than two figures out there at once
const DWELL_MIN = 2.5;            // seconds standing on the worm's ground
const DWELL_SPAN = 4.0;
const BITE_RADIUS = 0.75;         // head-to-figure, world units
const SNACK_SAFE_RADIUS = 3.2;    // never send a figure into a worm already standing there
const BAKE_MIN = 26;              // seconds before a replacement bakes back in
const BAKE_SPAN = 20;
const CRUMB_PER_SNACK = 12;
const CRUMB_MAX = 48;             // shared-batch pool: two snacks' worth, no more
const CRUMB_LIFE = 0.85;          // seconds
const CRUMB_GRAVITY = 7.5;        // units/sec^2

/** Squared distance from a point to a line segment, in the ground plane. */
function pointSegDist2(px, pz, ax, az, bx, bz) {
  const abx = bx - ax, abz = bz - az;
  const len2 = abx * abx + abz * abz;
  let t = len2 > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const dx = px - (ax + abx * t), dz = pz - (az + abz * t);
  return dx * dx + dz * dz;
}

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
 *   `cx`/`cz` are the renderer's grid->world centring offsets, so the snack
 *   lane can read the worm's head in the same space the village is drawn in.
 *   `anchors`: issue #252 item 2 — in Sandbox the folk bind to live chalets/
 *   stalls/ponds pools; the arena path keeps using the authored graph/roster.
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

  // ---- Dual-source anchor state (issue #252 item 2) --------------------
  // Sandbox: walkers roam between live chalets/stalls; skaters skate on live
  // ponds. Arena: authored graph/roster exactly as before.
  let src = "arena";           // "arena" | "sandbox" | "off"
  let liveWalkerAnchors = [];  // chalets + stalls merged, decentered world coords
  let livePondAnchors = [];    // ponds pool, decentered world coords
  let liveWalkerCount = 0;     // how many walkers are bound to live anchors
  let liveSkaterCount = 0;     // how many skaters are bound to live ponds

  // ---- Per-variant local box transforms ------------------------------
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
  // Snacks scatter crumbs into the SAME instanced batch as the folk (issue
  // #289): the lane adds instances, never a second draw call.
  const MAX = (WALKERS + SKATERS) * maxBoxes + CRUMB_MAX;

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
  const qCrumb = new THREE.Quaternion();
  const qCrumb2 = new THREE.Quaternion();
  const crumbM = new THREE.Matrix4();
  const crumbScl = new THREE.Vector3();
  const AXIS_X = new THREE.Vector3(1, 0, 0);
  const AXIS_Y = new THREE.Vector3(0, 1, 0);

  // ---- Crumb pool (snack lane) ------------------------------------
  // Fixed-size ring, reused: a dead crumb is life <= 0 and stops being
  // written. Allocated once, so a snack never touches the heap.
  const crumbs = [];
  for (let i = 0; i < CRUMB_MAX; i++) {
    crumbs.push({
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
      rot: 0, spin: 0, size: 0.06, life: 0, max: 1, color: "#b5793f",
    });
  }
  let crumbCursor = 0;
  let liveCrumbs = 0;

  // ---- Snack lane state --------------------------------------------
  const snackRnd = mulberry32(0x289ac0de);
  let nextTrespassAt = TRESPASS_FIRST;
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

  // ---- Live anchor binding (issue #252 item 2) -------------------------
  // In Sandbox, rebind walkers to live chalets/stalls and skaters to live
  // ponds. Called each frame from update(); the pools are reset by the
  // renderer's streamed-window rebuild, so we re-read them every frame.
  function bindLiveAnchors() {
    liveWalkerAnchors.length = 0;
    livePondAnchors.length = 0;
    if (!anchors) return;

    // Collect chalets + stalls as walker destinations.
    const ch = anchors.chalets;
    const st = anchors.stalls;
    if (ch) for (let i = 0; i < ch.n; i++) liveWalkerAnchors.push(ch[i]);
    if (st) for (let i = 0; i < st.n; i++) liveWalkerAnchors.push(st[i]);

    // Collect ponds as skater centers.
    const pd = anchors.ponds;
    if (pd) for (let i = 0; i < pd.n; i++) livePondAnchors.push(pd[i]);

    // Bind walkers: each walker gets assigned to a live anchor (cycling).
    // When no live anchors, liveWalkerCount = 0 => no walkers drawn.
    liveWalkerCount = Math.min(WALKERS, liveWalkerAnchors.length);
    for (let i = 0; i < WALKERS; i++) {
      const f = folk[i];
      if (f.skating) continue;
      if (i < liveWalkerCount) {
        const a = liveWalkerAnchors[i % liveWalkerAnchors.length];
        // Rebind the walker's position to the live anchor.
        // The walker's path/idle state is preserved; only the world position
        // shifts to the live anchor. The gait/bob/roll animation is untouched.
        f.x = a.x;
        f.z = a.z;
        f.node = 0;  // sandbox walkers don't use the authored graph
        f.last = 0;
        f.path = [];
      }
    }

    // Bind skaters: each skater gets assigned to a live pond (cycling).
    // When no live ponds, liveSkaterCount = 0 => no skaters drawn.
    liveSkaterCount = Math.min(SKATERS, livePondAnchors.length);
    for (let i = 0; i < SKATERS; i++) {
      const f = folk[WALKERS + i];
      if (i < liveSkaterCount) {
        const a = livePondAnchors[i % livePondAnchors.length];
        // Rebind the skater's pond center. The figure-8 math uses rx/rz
        // (ellipse radii) which are preserved from the authored roster;
        // only the pond center (x, z) shifts to the live anchor.
        // Store the live pond center on the skater for stepSkater to use.
        f.pondX = a.x;
        f.pondZ = a.z;
        f.pondW = a.w || 6.0;  // default pond width if anchor doesn't carry it
        f.pondD = a.d || 3.0;  // default pond depth
      }
    }
  }

  // ---- Stepping ------------------------------------------------------
  /** Walk `f` toward a ground point. Returns true on arrival. */
  function advanceToward(f, tx, tz, dt) {
    const dx = tx - f.x, dz = tz - f.z;
    const d = Math.hypot(dx, dz);
    if (d <= ARRIVE) { f.x = tx; f.z = tz; return true; }
    const step = Math.min(d, WALK_SPEED * dt);
    f.x += (dx / d) * step;
    f.z += (dz / d) * step;
    // Ease into the turn rather than snapping at every corner.
    f.yaw += angleDelta(f.yaw, Math.atan2(dx, dz)) * Math.min(1, TURN_RATE * dt);
    f.gait = (f.gait + dt * 2.15) % 1;
    f.moving = true;
    return false;
  }

  function stepWalker(f, dt) {
    // The snack lane owns its phases outright (issue #289).
    if (f.phase === "toPlatform") {
      if (advanceToward(f, f.spot.x, f.spot.z, dt)) {
        f.phase = "onPlatform";
        f.dwell = DWELL_MIN + f.rndPick() * DWELL_SPAN;
        f.moving = false;
      }
      return;
    }
    if (f.phase === "onPlatform") {
      f.moving = false;
      f.dwell -= dt;
      if (f.dwell <= 0) f.phase = "backOff";
      return;
    }
    if (f.phase === "backOff") {
      if (advanceToward(f, f.spot.fromX, f.spot.fromZ, dt)) {
        f.node = f.spot.from;
        f.last = f.spot.from;
        f.path = [];
        f.spot = null;
        f.phase = "idle";
        f.idle = idleFor(f.node);
        f.moving = false;
      }
      return;
    }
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
    // Dual-source pond center (issue #252 item 2):
    // Sandbox: use the live pond anchor (f.pondX, f.pondZ).
    // Arena: use the authored roster.pond.
    const c = (src === "sandbox" && f.pondX !== undefined)
      ? { x: f.pondX, z: f.pondZ }
      : roster.pond;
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

  // ---- Snack lane (issue #289) -------------------------------------
  /** The worm's head in village world space, or null when there is no worm. */
  function wormHeadWorld() {
    const h = game.worm && game.worm[0];
    if (!h || typeof h.x !== "number" || typeof h.y !== "number") return null;
    headNow.x = h.x - cx;
    headNow.z = h.y - cz;
    return headNow;
  }

  /** Figures currently out on the worm's ground. */
  function liveTrespassers() {
    let n = 0;
    for (const f of folk) if (!f.eaten && f.spot) n++;
    return n;
  }

  /**
   * Send one idle figure out onto the playfield. Declined in Sandbox (the
   * village is not drawn there) and whenever every spot is already claimed
   * or the worm is already standing on it — a figure that vanishes the
   * instant it arrives reads as a bug, not a gag. The timer re-arms either
   * way so a declined attempt is not a stuck lane.
   */
  function scheduleTrespass(t, head) {
    nextTrespassAt = t + TRESPASS_EVERY + snackRnd() * TRESPASS_SPAN;
    if (game.sandbox || !spots.length) return;
    if (liveTrespassers() >= TRESPASS_MAX_LIVE) return;
    const idle = [];
    for (let i = 0; i < WALKERS; i++) {
      const f = folk[i];
      if (!f.eaten && f.phase === "idle") idle.push(f);
    }
    if (!idle.length) return;
    const f = idle[(snackRnd() * idle.length) | 0];
    const claimed = new Set();
    for (const g of folk) if (g !== f && g.spot) claimed.add(g.spot.x + ":" + g.spot.z);
    const start = (snackRnd() * spots.length) | 0;
    for (let k = 0; k < spots.length; k++) {
      const s = spots[(start + k) % spots.length];
      if (claimed.has(s.x + ":" + s.z)) continue;
      if (head && Math.hypot(s.x - head.x, s.z - head.z) < SNACK_SAFE_RADIUS) continue;
      f.spot = s;
      f.phase = "toPlatform";
      return;
    }
  }

  /** The worm took the figure: crumbs in its own colours, then a bake timer. */
  function eatFolk(f, t) {
    f.eaten = true;
    f.moving = false;
    f.phase = "eaten";
    f.spot = null;
    f.bakeAt = t + BAKE_MIN + f.rndPick() * BAKE_SPAN;
    snacks++;
    spawnCrumbs(f);
    if (onSnack) onSnack(f);
  }

  /** A replacement walks out of a village door; the crowd count is restored. */
  function reviveFolk(f) {
    const pool = doorNodes.length ? doorNodes : [0];
    const at = pool[(f.rndPick() * pool.length) | 0];
    const n = graph.nodes[at];
    f.x = n.x; f.z = n.z;
    f.node = at; f.last = at; f.path = [];
    f.spot = null;
    f.phase = "idle";
    f.idle = idleFor(at);
    f.eaten = false;
    f.bakeAt = 0;
  }

  /** Scatter the snack across the crumb pool — instances, not a new batch. */
  function spawnCrumbs(f) {
    if (reducedMotion()) return;
    const colors = f.parts.map((p) => p.color);
    for (let k = 0; k < CRUMB_PER_SNACK; k++) {
      const c = crumbs[crumbCursor];
      crumbCursor = (crumbCursor + 1) % CRUMB_MAX;
      // The ring can land on a crumb still in flight; the count has to
      // follow the reuse or the pool drifts and never drains.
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
      // A soft bounce on the snow so crumbs settle instead of sinking.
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

  /**
   * One tick of the lane: replacements back, bites resolved, next stray armed.
   * `t` is SECONDS. The renderer hands wall-clock ms, so update() converts
   * once here — every timer constant in this file is seconds.
   */
  function stepSnackLane(dt, t, head) {
    for (const f of folk) {
      if (f.eaten && t >= f.bakeAt) reviveFolk(f);
    }
    if (head) {
      const r2 = BITE_RADIUS * BITE_RADIUS;
      for (const f of folk) {
        if (f.eaten || f.skating || !f.spot) continue;
        // Segment, not point: at TURBO the head clears a figure between frames.
        const d2 = havePrevHead
          ? pointSegDist2(f.x, f.z, prevHeadX, prevHeadZ, head.x, head.z)
          : (f.x - head.x) * (f.x - head.x) + (f.z - head.z) * (f.z - head.z);
        if (d2 <= r2) eatFolk(f, t);
      }
    }
    if (t >= nextTrespassAt) scheduleTrespass(t, head);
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
      for (const c of crumbs) c.life = 0;
      liveCrumbs = 0;
      havePrevHead = false;
      return;
    }
    lastTs = ts;

    // ---- Dual-source binding (issue #252 item 2) -----------------------
    // Sandbox: rebind folk to live anchors each frame. The pools are reset
    // by the renderer's streamed-window rebuild, so we re-read them.
    // Arena: src stays "arena", no rebinding.
    if (game.sandbox) {
      bindLiveAnchors();
      src = (liveWalkerCount > 0 || liveSkaterCount > 0) ? "sandbox" : "off";
    } else {
      src = "arena";
    }

    const head = wormHeadWorld();
    // The renderer's clock is wall-clock ms; every lane timer is seconds.
    stepSnackLane(dt, ts / 1000, head);
    let i = 0;
    for (let fi = 0; fi < folk.length; fi++) {
      const f = folk[fi];
      if (f.eaten) continue;   // taken; back when the bake timer lands

      // In sandbox, skip folk that aren't bound to a live anchor.
      if (src === "sandbox") {
        if (f.skating && fi >= WALKERS && fi - WALKERS >= liveSkaterCount) continue;
        if (!f.skating && fi >= liveWalkerCount) continue;
      }

      // Eaten figures free their slice, so the slot is re-recorded per frame.
      f.base = i;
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
    stepCrumbs(dt);
    i = writeCrumbs(i);
    mesh.count = i;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    if (head) { prevHeadX = head.x; prevHeadZ = head.z; havePrevHead = true; }
    else havePrevHead = false;
  }

  /** Compact live state for the headless harness (cf. __cloudDebug). */
  function debug() {
    let moving = 0, idle = 0, skating = 0, trespassing = 0, eaten = 0;
    for (const f of folk) {
      if (f.eaten) eaten++;
      else if (f.spot) trespassing++;
      if (f.skating) skating++;
      else if (f.moving) moving++;
      else idle++;
    }
    return {
      theme: game.env.theme,
      src,
      instances: mesh.count,
      walkers: WALKERS,
      skaters: SKATERS,
      liveWalkers: liveWalkerCount,
      liveSkaters: liveSkaterCount,
      moving,
      idle,
      skating,
      trespassing,
      eaten,
      snacks,
      crumbs: liveCrumbs,
      nextTrespassIn: Math.max(0, Math.round(nextTrespassAt - lastTs / 1000)),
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
