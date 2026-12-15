// Allocation-free motion math and weather look-up tables for the ARCTIC rig.
// Everything here is pure data or fills caller-owned scratch objects.
import {
  ARCTIC_PAL as P, PROPS, PLAN, CABLE, DOME,
} from "../decor/arctic-tables.js";
import { EXPEDITION_PROPS, EXPEDITION_PLAN } from "../decor/arctic-expedition-tables.js";

export const CABLE_OFF = 0.28;
export const GONDOLA_TRAVEL = 16.0;
export const GONDOLA_DWELL = 2.8;
export const GONDOLA_HALF = GONDOLA_TRAVEL + GONDOLA_DWELL;
export const GONDOLA_CYCLE = GONDOLA_HALF * 2;
// Rest just clear of each station roof rather than inside the terminal mesh.
export const GONDOLA_MIN_S = 0.07;
export const GONDOLA_MAX_S = 0.93;
export const DOME_SWEEP_RATE = 0.085;

export function smootherstep(p) {
  const x = p < 0 ? 0 : p > 1 ? 1 : p;
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** Move `cur` toward `target` over independent ramp times (seconds). */
export function approach(cur, target, dt, upTime, downTime) {
  const delta = target - cur;
  if (Math.abs(delta) < 1e-5) return target;
  const time = delta > 0 ? upTime : downTime;
  const step = time > 0 ? dt / time : 1;
  if (Math.abs(delta) <= step) return target;
  return cur + Math.sign(delta) * step;
}

export function prepareRoute(route) {
  const n = Math.max(0, route.length - 1);
  const segs = new Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const ax = route[i][0], az = route[i][1];
    const bx = route[i + 1][0], bz = route[i + 1][1];
    const len = Math.hypot(bx - ax, bz - az);
    segs[i] = { ax, az, bx, bz, len, start: total };
    total += len;
  }
  return { segs, total };
}

/** Ping-pong along a prepared polyline; writes {x, z, dx, dz} into `out`. */
export function sampleRoute(data, dist, out) {
  const { segs, total } = data;
  if (!segs.length) {
    out.x = 0; out.z = 0; out.dx = 0; out.dz = 1;
    return out;
  }
  const loop = total * 2;
  let d = ((dist % loop) + loop) % loop;
  let dir = 1;
  if (d > total) { d = loop - d; dir = -1; }
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (d <= s.start + s.len || i === segs.length - 1) {
      const t = s.len > 0 ? Math.min(1, Math.max(0, (d - s.start) / s.len)) : 0;
      out.x = s.ax + (s.bx - s.ax) * t;
      out.z = s.az + (s.bz - s.az) * t;
      out.dx = s.len ? ((s.bx - s.ax) / s.len) * dir : 0;
      out.dz = s.len ? ((s.bz - s.az) / s.len) * dir : 1;
      return out;
    }
  }
  out.x = segs[0].ax; out.z = segs[0].az; out.dx = 0; out.dz = 1;
  return out;
}

/** Precompute one lane of the shared upper -> lower cable line. */
export function prepareCable(upper, lower, lane) {
  const dx = lower.x - upper.x, dy = lower.y - upper.y, dz = lower.z - upper.z;
  const yaw = Math.atan2(dx, dz);
  return {
    x: upper.x, y: upper.y, z: upper.z,
    dx, dy, dz, yaw,
    px: Math.cos(yaw), pz: -Math.sin(yaw),
    lane,
  };
}

/**
 * Ease a gondola between the upper terminal (s=0) and the lower station
 * (s=1), dwelling at both ends. `phaseFrac` offsets the cycle (0..1).
 */
export function sampleGondola(cable, tSec, phaseFrac, out) {
  const u = (((tSec + phaseFrac * GONDOLA_CYCLE) % GONDOLA_CYCLE) + GONDOLA_CYCLE) % GONDOLA_CYCLE;
  let progress, dir, moving, dwell;
  if (u < GONDOLA_DWELL) {
    progress = 0; dir = 1; moving = false; dwell = true;
  } else if (u < GONDOLA_DWELL + GONDOLA_TRAVEL) {
    progress = smootherstep((u - GONDOLA_DWELL) / GONDOLA_TRAVEL);
    dir = 1; moving = true; dwell = false;
  } else if (u < GONDOLA_DWELL * 2 + GONDOLA_TRAVEL) {
    progress = 1; dir = -1; moving = false; dwell = true;
  } else {
    progress = 1 - smootherstep((u - GONDOLA_DWELL * 2 - GONDOLA_TRAVEL) / GONDOLA_TRAVEL);
    dir = -1; moving = true; dwell = false;
  }
  const s = GONDOLA_MIN_S + (GONDOLA_MAX_S - GONDOLA_MIN_S) * progress;
  out.progress = progress; out.s = s;
  out.dir = dir; out.moving = moving; out.dwell = dwell;
  out.x = cable.x + cable.dx * s + cable.px * cable.lane;
  out.y = cable.y + cable.dy * s;
  out.z = cable.z + cable.dz * s + cable.pz * cable.lane;
  out.yaw = cable.yaw + (dir < 0 ? Math.PI : 0);
  return out;
}

export function beaconPulse(t, phase) {
  const p = 0.5 + 0.5 * Math.sin(t * 2.05 + phase);
  return p * p;
}

// ---- Storm accumulation / frost cap / window glow tables ----------------
// Built once at module load. Rig draws them scaled by the eased `storm` value.

const CAP_SPECS = {
  hut: [
    { y: 3.87, lx: 0, lz: 0, w: 3.0, d: 2.4, h: 0.19, off: 0 },
    { y: 3.87, lx: 0, lz: 0, w: 2.12, d: 1.5, h: 0.17, off: 0.15 },
    { y: 3.87, lx: 0, lz: 0, w: 1.15, d: 0.8, h: 0.15, off: 0.29 },
  ],
  hutTall: [
    { y: 5.74, lx: 0, lz: 0, w: 3.12, d: 2.42, h: 0.2, off: 0 },
    { y: 5.74, lx: 0, lz: 0, w: 2.25, d: 1.68, h: 0.17, off: 0.16 },
    { y: 5.74, lx: 0, lz: 0, w: 1.25, d: 0.88, h: 0.15, off: 0.3 },
  ],
  shed: [
    { y: 2.05, lx: 0, lz: 0, w: 1.48, d: 1.28, h: 0.18, off: 0 },
    { y: 2.05, lx: 0, lz: 0, w: 0.9, d: 0.74, h: 0.15, off: 0.14 },
  ],
  tentOrange: [
    { y: 2.7, lx: 0, lz: 0, w: 0.74, d: 0.68, h: 0.18, off: 0 },
    { y: 2.7, lx: 0, lz: 0, w: 0.45, d: 0.4, h: 0.13, off: 0.13 },
  ],
  tentTeal: [
    { y: 2.7, lx: 0, lz: 0, w: 0.74, d: 0.68, h: 0.18, off: 0 },
    { y: 2.7, lx: 0, lz: 0, w: 0.45, d: 0.4, h: 0.13, off: 0.13 },
  ],
  liftStation: [
    { y: 3.22, lx: -0.7, lz: 0.35, w: 1.5, d: 1.3, h: 0.19, off: 0 },
    { y: 3.22, lx: -0.7, lz: 0.35, w: 0.95, d: 0.8, h: 0.15, off: 0.14 },
  ],
  topStation: [
    { y: 2.17, lx: 0, lz: 0, w: 2.08, d: 1.58, h: 0.19, off: 0 },
    { y: 2.17, lx: 0, lz: 0, w: 1.38, d: 0.98, h: 0.15, off: 0.14 },
  ],
};

const DRIFT_SPECS = {
  hut: [
    { lx: 1.95, lz: 0.2, w: 1.15, d: 2.45, h: 0.5 },
    { lx: -1.55, lz: -1.0, w: 0.95, d: 1.25, h: 0.32 },
  ],
  hutTall: [
    { lx: 2.1, lz: 0.2, w: 1.3, d: 2.55, h: 0.55 },
    { lx: -1.7, lz: -1.0, w: 1.0, d: 1.3, h: 0.34 },
  ],
  shed: [
    { lx: 1.18, lz: 0.05, w: 0.82, d: 1.55, h: 0.36 },
  ],
  tentOrange: [
    { lx: 1.95, lz: 0.05, w: 0.82, d: 1.95, h: 0.31 },
  ],
  tentTeal: [
    { lx: 1.95, lz: 0.05, w: 0.82, d: 1.95, h: 0.31 },
  ],
  liftStation: [
    { lx: 1.95, lz: 0.1, w: 1.05, d: 2.2, h: 0.4 },
  ],
  topStation: [
    { lx: 1.95, lz: 0, w: 0.95, d: 1.9, h: 0.36 },
  ],
};

function worldPoint(lx, lz, px, pz, yaw, scale) {
  const rx = lx * scale, rz = lz * scale;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: px + rx * c + rz * s, z: pz - rx * s + rz * c };
}

function buildStormTables() {
  const caps = [];
  const drifts = [];
  const windows = [];

  const addCaps = (name, x, z, deg, scale, baseY) => {
    const specs = CAP_SPECS[name];
    if (!specs) return;
    const yaw = (deg * Math.PI) / 180;
    for (const sp of specs) {
      const w = worldPoint(sp.lx, sp.lz, x, z, yaw, scale);
      caps.push({
        x: w.x, z: w.z, y: baseY + sp.y * scale, yaw,
        w: sp.w * scale, d: sp.d * scale, h: sp.h * scale, off: sp.off * scale,
        color: sp.off === 0 ? P.SNOW_L : P.SNOW,
      });
    }
  };
  const addDrifts = (name, x, z, deg, scale, baseY) => {
    const specs = DRIFT_SPECS[name];
    if (!specs) return;
    const yaw = (deg * Math.PI) / 180;
    for (const sp of specs) {
      const w = worldPoint(sp.lx, sp.lz, x, z, yaw, scale);
      drifts.push({
        x: w.x, z: w.z, y: baseY, yaw,
        w: sp.w * scale, d: sp.d * scale, h: sp.h * scale,
        color: P.SNOW_L,
      });
    }
  };
  const addWindows = (name, x, z, deg, scale, baseY) => {
    const tmpl = PROPS[name] || EXPEDITION_PROPS[name];
    if (!tmpl) return;
    const yaw = (deg * Math.PI) / 180;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const rel of tmpl) {
      if (rel.k !== "g" || (rel.c !== P.AMBER && rel.c !== P.AMBER_L)) continue;
      const rx = rel.x * scale, rz = rel.z * scale;
      windows.push({
        x: x + rx * c + rz * s, z: z - rx * s + rz * c,
        y: baseY + (rel.y + rel.sy / 2) * scale, yaw,
        w: rel.sx * scale * 1.08, h: rel.sy * scale * 1.06, d: rel.sz * scale * 1.25,
        color: rel.c,
      });
    }
  };

  for (const [name, x, z, deg, scale] of PLAN) {
    addCaps(name, x, z, deg, scale, 0);
    addDrifts(name, x, z, deg, scale, 0);
    addWindows(name, x, z, deg, scale, 0);
  }
  for (const [name, x, z, deg, scale] of EXPEDITION_PLAN) {
    addCaps(name, x, z, deg, scale, 0);
    addDrifts(name, x, z, deg, scale, 0);
    addWindows(name, x, z, deg, scale, 0);
  }

  const ls = CABLE.lowerStation;
  addCaps("liftStation", ls.x, ls.z, (ls.yaw * 180) / Math.PI, 1, ls.baseY);
  addDrifts("liftStation", ls.x, ls.z, (ls.yaw * 180) / Math.PI, 1, ls.baseY);
  addWindows("liftStation", ls.x, ls.z, (ls.yaw * 180) / Math.PI, 1, ls.baseY);
  const us = CABLE.upperStation;
  addCaps("topStation", us.x, us.z, (us.yaw * 180) / Math.PI, 1, us.baseY);
  addDrifts("topStation", us.x, us.z, (us.yaw * 180) / Math.PI, 1, us.baseY);
  addWindows("topStation", us.x, us.z, (us.yaw * 180) / Math.PI, 1, us.baseY);

  // Observatory dome crown + its warm stone windows/transom.
  const b = DOME.baseY;
  caps.push(
    { x: DOME.x, z: DOME.z, y: b + 5.06, yaw: 0, w: 0.98, d: 0.98, h: 0.19, off: 0, color: P.SNOW_L },
    { x: DOME.x, z: DOME.z, y: b + 5.06, yaw: 0, w: 0.58, d: 0.58, h: 0.15, off: 0.15, color: P.SNOW },
  );
  drifts.push(
    { x: DOME.x + 2.55, z: DOME.z + 0.35, y: b + 0.4, yaw: Math.PI / 2, w: 1.0, d: 2.5, h: 0.48, color: P.SNOW_L },
    { x: DOME.x - 2.5, z: DOME.z - 0.2, y: b + 0.4, yaw: Math.PI / 2, w: 0.85, d: 1.8, h: 0.34, color: P.SNOW },
  );
  /** @type {[number, number, number, number, number, number, string][]} */
  const obsWindows = [
    [-0.9, 0.75, 1.92, 0.34, 0.5, 0.05, P.AMBER],
    [0.9, 0.75, 1.92, 0.34, 0.5, 0.05, P.AMBER],
    [1.92, 0.75, 0, 0.05, 0.5, 0.34, P.AMBER],
    [-1.92, 0.75, 0, 0.05, 0.5, 0.34, P.AMBER],
    [0, 1.19, 1.95, 0.56, 0.14, 0.05, P.AMBER_L],
  ];
  for (const [lx, ly, lz, w, h, d, color] of obsWindows) {
    windows.push({
      x: DOME.x + lx, z: DOME.z + lz, y: b + ly + h / 2,
      yaw: Math.abs(lx) > 1.5 ? Math.PI / 2 : 0,
      w: Math.abs(lx) > 1.5 ? d : w, h, d: Math.abs(lx) > 1.5 ? w : d,
      color,
    });
  }
  return { caps, drifts, windows };
}

export const STORM_TABLES = Object.freeze(buildStormTables());

/** Mint/violet aurora ribbons high in the polar sky (behind the plain). */
export const AURORA_RIBBONS = Object.freeze([
  { z: -53, y: 17.0, color: "#5eead4", len: 68, height: 5.4, amp: 1.9, ph: 0.0, spd: 0.32, lean: 0.8 },
  { z: -57, y: 20.4, color: "#a78bfa", len: 60, height: 3.8, amp: 1.5, ph: 1.7, spd: 0.27, lean: 1.1 },
  { z: -49, y: 14.4, color: "#34d399", len: 52, height: 2.9, amp: 1.2, ph: 3.1, spd: 0.42, lean: 0.5 },
  { z: -60, y: 23.0, color: "#c4b5fd", len: 64, height: 3.2, amp: 1.6, ph: 4.4, spd: 0.23, lean: -0.9 },
]);
export const AURORA_COLS = 24;
export const AURORA_BANDS = 3;
