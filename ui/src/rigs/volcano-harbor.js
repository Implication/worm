// worm#191 / K4 — the harbor *renderer*. A pure function of the machine sample
// and the frame context: it writes only finite instanced transforms into the
// rig's existing pools (harbor blocks, lamps, steam mist). It owns no state and
// no progress — the world (volcano-harbor.js) does; this only shows confirmed
// outcomes. Scenery-only: no worm interaction, no terrain/agent rules.
//
// Winter note: K1's WINTER_CRUST beat already lamps the beacon sockets with pose
// lanterns, so the harbor layer DEFERS any socket a pose lantern owns (no
// double-draw). Every other structure is drawn from frozen, verified geometry.

import {
  HARBOR_SAFE_EDGE,
  HARBOR_DELIVERY_BERTHS,
  HARBOR_OLD_PIER,
} from "../volcano-harbor.js";
import { VOLCANO_BEACON_SOCKETS, VOLCANO_CHANNEL_SEGMENTS, volcanoRimSeat } from "../volcano-seasons.js";

// Harbor palette (local — PAL is module-private in volcano-seasons).
const wood = 0x6b442a;
const drift = 0x4c372b;
const obsidian = 0x211e28;
const slate = 0x35303a;
const gold = 0xfbbf24;
const core = 0xfde68a;
const ember = 0xe86a2c;
const ashCol = 0x9a93a6;
const steamCol = 0xc6cbcf;
const lampDark = 0x302832;
// Crew coat colors (shared with the rig's resident palette feel).
const coats = [0x40818a, 0xc37353, 0x7179a0, 0xb08d54];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v) => (Number.isFinite(v) ? v : 0);
const lerp = (a, b, t) => a + (b - a) * t;
// Yaw facing a direction, guarded against a zero-length vector.
const faceYaw = (dx, dz) => (dx === 0 && dz === 0 ? 0 : Math.atan2(dz, dx));

export function createVolcanoHarborDraw({ put, pools }) {
  const blocks = pools.blocks;
  const lights = pools.lights;
  const mist = pools.mist;

  const coastSockets = VOLCANO_BEACON_SOCKETS.filter((s) => s.line === "coast");
  const safeEdge = HARBOR_SAFE_EDGE.points;
  const shoreRun = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === "SHORE_RUN");
  const deltaApron = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === "DELTA_APRON");
  // Fixed hot-rock steam sources along the shore channel + delta apron.
  const steamSrc = [];
  if (shoreRun) for (let i = 0; i <= 5; i++) { const t = i / 5; steamSrc.push([lerp(shoreRun.from.x, shoreRun.to.x, t), lerp(shoreRun.from.z, shoreRun.to.z, t)]); }
  if (deltaApron) for (let i = 0; i <= 2; i++) { const t = i / 2; steamSrc.push([lerp(deltaApron.from.x, deltaApron.to.x, t), lerp(deltaApron.from.z, deltaApron.to.z, t)]); }

  function draw(ctx, s, anchors) {
    if (!s || !s.surfaces) return;
    const t = num(ctx.t);
    const wind = num(ctx.wind);
    const sur = s.surfaces;
    const rm = !!s.reducedMotion;
    const lanterns = anchors && anchors.lanterns ? anchors.lanterns : { n: 0 };
    // A pose lantern within 0.15 of a socket owns it (K1 winter beat wins).
    const owned = (x, z) => {
      for (let i = 0; i < lanterns.n; i++) {
        const l = lanterns[i];
        if (l && Math.abs(l.x - x) < 0.15 && Math.abs(l.z - z) < 0.15) return true;
      }
      return false;
    };

    lookout(s, sur, t, rm);
    beacons(s, sur, t, rm, owned);
    safeEdgeLine(s, t, rm);
    delivery(s, t, rm);
    inland(s, sur, t, rm);
    if (sur.rockSteam > 0.02) steam(sur.rockSteam, t, wind, rm);
    if (sur.hotCover > 0.02) sheen(sur.hotCover);
  }

  // --- the ash-buried rim lookout -------------------------------------------
  function lookout(s, sur, t, rm) {
    const seat = volcanoRimSeat(s.season || "SPRING_RUNOFF");
    const deckY = seat.y + 0.09;
    // Deck + cantilever toward the coast + support posts down to the rim hex.
    put(blocks, seat.x, deckY, seat.z, 2.1, 0.18, 2.1, wood, 0);
    put(blocks, seat.x + 0.9, deckY - 0.02, seat.z + 0.5, 1.5, 0.12, 0.7, drift, faceYaw(0.9, 0.5));
    put(blocks, seat.x - 0.7, seat.y - 0.55, seat.z - 0.6, 0.22, 1.1, 0.22, obsidian, 0);
    put(blocks, seat.x + 0.7, seat.y - 0.55, seat.z + 0.6, 0.22, 1.1, 0.22, obsidian, 0);
    // Canopy (ash loads the awning) + two railings.
    put(blocks, seat.x, deckY + 1.15, seat.z, 2.4, 0.12, 2.4, drift, 0);
    put(blocks, seat.x, deckY + 1.05, seat.z - 1.15, 2.4, 0.14, 0.34, slate, 0);
    put(blocks, seat.x - 1.15, deckY + 1.05, seat.z, 0.34, 0.14, 2.4, slate, 0);
    // Stair from the tier-4 lip up to the seat.
    const sb = seat.stairBase;
    const steps = clamp(Math.round(Math.abs(seat.y - sb.y) / 0.34), 3, 9);
    for (let i = 1; i <= steps; i++) {
      const f = i / (steps + 1);
      put(blocks, lerp(sb.x, seat.x, f), lerp(sb.y, deckY, f), lerp(sb.z, seat.z, f), 0.9, 0.12, 0.5, drift, faceYaw(seat.x - sb.x, seat.z - sb.z));
    }
    // Storm shutters fold down over the canopy edges.
    if (sur.shutter > 0.02) {
      const open = 1 - sur.shutter; // 1 = fully shut
      put(blocks, seat.x, deckY + 0.55, seat.z - 1.2, 2.3, 1.1 * open + 0.12, 0.1, obsidian, 0, 0, 0.9, (open - 0.5) * 0.5);
      put(blocks, seat.x - 1.2, deckY + 0.55, seat.z, 0.1, 1.1 * open + 0.12, 2.3, obsidian, 0, 0, 0.9, 0);
    }
    // Working light: dims as the storm moves it inland.
    const lampGain = clamp(0.9 * (1 - sur.lightsInland) + 0.06, 0, 1.2);
    const flick = rm ? 1 : 0.85 + 0.15 * Math.sin(t * 7.3 + seat.x);
    put(lights, seat.x + 0.2, deckY + 0.95, seat.z + 0.2, 0.24, 0.24, 0.24, sur.lightsInland > 0.5 ? lampDark : core, 0, 0, lampGain * flick);
    // Ash/snow loads the deck + awning.
    if (sur.ashLoad > 0.02) {
      const a = sur.ashLoad;
      put(blocks, seat.x, deckY + 0.11, seat.z, 2.0 * (0.5 + 0.5 * a), 0.06 + 0.1 * a, 2.0 * (0.5 + 0.5 * a), ashCol, 0, 0, 0.5 + 0.4 * a);
      put(blocks, seat.x, deckY + 1.24, seat.z, 2.3 * (0.5 + 0.5 * a), 0.05 + 0.09 * a, 2.3 * (0.5 + 0.5 * a), ashCol, 0, 0, 0.5 + 0.4 * a);
    }
  }

  // --- the shore pier warning beacons + the restored coast line --------------
  function beacons(s, sur, t, rm, owned) {
    const lit = s.beacons && Array.isArray(s.beacons.lit) ? s.beacons.lit : [];
    const count = s.beacons ? num(s.beacons.count) : 0;
    // Restored coast beacons, one by one on cooled rock.
    for (let i = 0; i < coastSockets.length; i++) {
      const sk = coastSockets[i];
      if (owned(sk.x, sk.z)) continue; // K1 winter lanterns own this socket
      const isLit = i < count && !!lit[i];
      put(blocks, sk.x, sk.y + 0.34, sk.z, 0.16, 0.68, 0.16, obsidian, 0);
      put(blocks, sk.x, sk.y + 0.06, sk.z, 0.34, 0.12, 0.34, slate, 0);
      const flick = rm ? 1 : 0.86 + 0.14 * Math.sin(t * 6.1 + i * 2.2);
      put(lights, sk.x, sk.y + 0.74, sk.z, 0.22, 0.26, 0.22, isLit ? gold : lampDark, 0, 0, isLit ? 0.95 * flick : 0.12);
      if (sur.ashLoad > 0.02) put(blocks, sk.x, sk.y + 0.9, sk.z, 0.3, 0.05 + 0.07 * sur.ashLoad, 0.3, ashCol, 0, 0, 0.5 + 0.4 * sur.ashLoad);
    }
    // Old pier landing + its warning beacon (lit by the storm front).
    const root = HARBOR_OLD_PIER.root;
    const head = HARBOR_OLD_PIER.head;
    const yaw = faceYaw(head.x - root.x, head.z - root.z);
    const len = Math.hypot(head.x - root.x, head.z - root.z);
    for (let i = 0; i <= 3; i++) {
      const f = i / 3;
      put(blocks, lerp(root.x, head.x, f), 0.22, lerp(root.z, head.z, f), len / 3 + 0.15, 0.1, 0.6, drift, yaw);
    }
    put(blocks, root.x, 0.1, root.z - 0.3, 0.14, 0.5, 0.14, obsidian, 0);
    put(blocks, root.x, 0.1, root.z + 0.3, 0.14, 0.5, 0.14, obsidian, 0);
    const warnGain = clamp(0.18 + 0.82 * sur.beaconWarn, 0, 1.2);
    const warnFlick = rm ? 1 : 0.7 + 0.3 * Math.sin(t * 9.0);
    put(lights, root.x, 0.62, root.z, 0.2, 0.24, 0.2, sur.beaconWarn > 0.5 ? ember : lampDark, 0, 0, warnGain * warnFlick);
    if (sur.ashLoad > 0.02) put(blocks, lerp(root.x, head.x, 0.5), 0.3, lerp(root.z, head.z, 0.5), len * 0.6, 0.05 + 0.07 * sur.ashLoad, 0.5, ashCol, yaw, 0, 0.5 + 0.4 * sur.ashLoad);
  }

  // --- the HERO-marked safe edge (progressive line + nameless crew) ---------
  function safeEdgeLine(s, t, rm) {
    const se = s.safeEdge;
    if (!se || !se.active) return;
    const progress = clamp(num(se.progress), 0, 1);
    const n = safeEdge.length;
    for (let i = 0; i < n; i++) {
      const p = safeEdge[i];
      const marked = n > 1 ? i / (n - 1) <= progress + 1e-6 : progress >= 1;
      put(blocks, p.x, p.y + 0.2, p.z, 0.1, 0.4, 0.1, drift, 0);
      const flick = rm ? 1 : 0.85 + 0.15 * Math.sin(t * 5.5 + i);
      put(lights, p.x, p.y + 0.44, p.z, 0.14, 0.14, 0.14, marked ? gold : lampDark, 0, 0, marked ? 0.8 * flick : 0.12);
      // A low chain link to the next marker once both are marked.
      if (marked && i < n - 1) {
        const q = safeEdge[i + 1];
        put(blocks, (p.x + q.x) / 2, p.y + 0.3, (p.z + q.z) / 2, Math.hypot(q.x - p.x, q.z - p.z), 0.03, 0.03, slate, faceYaw(q.x - p.x, q.z - p.z));
      }
    }
    // The nameless crew marker walks the line as it is laid (no named visit).
    const fi = progress * (n - 1);
    const i0 = clamp(Math.floor(fi), 0, n - 1);
    const i1 = clamp(i0 + 1, 0, n - 1);
    const f = fi - i0;
    const cx = lerp(safeEdge[i0].x, safeEdge[i1].x, f);
    const cz = lerp(safeEdge[i0].z, safeEdge[i1].z, f);
    const cy = lerp(safeEdge[i0].y, safeEdge[i1].y, f);
    const bob = rm ? 0 : 0.03 * Math.sin(t * 6.0);
    put(blocks, cx, cy + 0.34 + bob, cz, 0.26, 0.5, 0.2, coats[(i0 + 1) % coats.length], faceYaw(safeEdge[i1].x - safeEdge[i0].x, safeEdge[i1].z - safeEdge[i0].z));
    put(blocks, cx, cy + 0.66 + bob, cz, 0.18, 0.16, 0.18, 0xd99769, 0);
  }

  // --- the delivery skiff: never leaves the quiet inlet ----------------------
  function delivery(s, t, rm) {
    const d = s.delivery || { state: "idle", progress: 0 };
    const a = HARBOR_DELIVERY_BERTHS.newCoast;
    const b = HARBOR_DELIVERY_BERTHS.oldPier;
    const p = clamp(num(d.progress), 0, 1);
    let x = a.x, z = a.z, yaw = 0;
    if (d.state === "misrouted") { x = lerp(a.x, b.x, p); z = lerp(a.z, b.z, p); yaw = faceYaw(b.x - a.x, b.z - a.z); }
    else if (d.state === "correcting") { x = lerp(b.x, a.x, p); z = lerp(b.z, a.z, p); yaw = faceYaw(a.x - b.x, a.z - b.z); }
    const bob = rm ? 0 : 0.03 * Math.sin(t * 2.4 + x);
    put(blocks, x, 0.14 + bob, z, 0.7, 0.16, 0.34, wood, yaw);
    put(blocks, x, 0.26 + bob, z, 0.4, 0.14, 0.24, drift, yaw); // cargo
    const flick = rm ? 1 : 0.85 + 0.15 * Math.sin(t * 5.0 + z);
    put(lights, x + 0.2 * Math.cos(yaw), 0.4 + bob, z - 0.2 * Math.sin(yaw), 0.12, 0.14, 0.12, gold, 0, 0, 0.6 * flick);
  }

  // --- the working lights moved inland by a storm ----------------------------
  function inland(s, sur, t, rm) {
    if (sur.lightsInland <= 0.02) return;
    // A sheltered lamp post east of the hot shore run, near the overlook foot.
    const bx = -15.2, bz = -12.9;
    put(blocks, bx, 0.3, bz, 0.16, 0.6, 0.16, obsidian, 0);
    for (let i = 0; i < 5; i++) {
      const ang = (i / 5) * Math.PI * 2;
      const flick = rm ? 1 : 0.8 + 0.2 * Math.sin(t * 6.7 + i * 1.7);
      put(lights, bx + Math.cos(ang) * 0.34, 0.62, bz + Math.sin(ang) * 0.34, 0.16, 0.18, 0.16, core, 0, 0, clamp(sur.lightsInland * flick, 0, 1.2));
    }
  }

  // --- rain steaming along the hot rock (bounded, local) ---------------------
  function steam(amount, t, wind, rm) {
    const n = steamSrc.length;
    for (let i = 0; i < n; i++) {
      const [sx, sz] = steamSrc[i];
      const phase = i * 1.7;
      const rise = rm ? 0.5 : (t * 0.55 + phase) % 1.6; // 0..1.6 m column
      const drift2 = rm ? 0 : wind * rise * 0.6;
      const fade = 1 - rise / 1.8;
      const w = 0.3 + rise * 0.5;
      put(mist, sx + drift2, 0.3 + rise, sz + drift2 * 0.4, w, 0.24 + rise * 0.4, w, steamCol, 0, 0, clamp(amount * fade * 0.5, 0, 0.6));
    }
  }

  // --- a hot front's bounded LOCAL deposit sheen (never an eruption claim) ---
  function sheen(amount) {
    const g = clamp(amount * 0.7, 0, 1);
    const seat = volcanoRimSeat("SPRING_RUNOFF");
    put(lights, seat.x, seat.y + 0.19, seat.z, 1.9, 0.03, 1.9, ember, 0, 0, g);
    const root = HARBOR_OLD_PIER.root, head = HARBOR_OLD_PIER.head;
    put(lights, (root.x + head.x) / 2, 0.29, (root.z + head.z) / 2, Math.hypot(head.x - root.x, head.z - root.z), 0.03, 0.5, ember, faceYaw(head.x - root.x, head.z - root.z), 0, g);
    if (shoreRun) {
      const mx = (shoreRun.from.x + shoreRun.to.x) / 2, mz = (shoreRun.from.z + shoreRun.to.z) / 2;
      put(lights, mx, 0.3, mz, 0.8, 0.03, 0.8, ember, 0, 0, g * 0.8);
    }
  }

  return { draw };
}