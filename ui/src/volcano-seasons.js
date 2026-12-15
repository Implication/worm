// worm#185 (K1) — the four seasonal stills of the VOLCANO peak and shore,

export const VOLCANO_SEASONS = Object.freeze([
  "SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST",
]);
export const DEFAULT_VOLCANO_SEASON = "SPRING_RUNOFF";
// Parity with the K2 wire vocabulary (src/landmark.rs stage + bay names).
export const VOLCANO_BAYS = Object.freeze(["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"]);

const TAU = Math.PI * 2;
const PK = { x: -25, z: -19 };
const CRATER = { x: PK.x + 1.2, z: PK.z - 0.7 };
const NOTCH_AZ = 0.4;                       // rim-hex-0 phase == the harbor notch
const HARBOR = { x: 25.5, z: 10.6 };
const SHELF_TOP = 0.2;
const RIM_CREST = 8.45;                     // rim hex base 7.3 + sy 1.15

// Tier DNA (decor/volcano.js section 4, unchanged): six hex tiers drifting
// slightly SE-up, top tier flattened into the crater bowl floor.
const tierBase = (k) => ({
  cx: PK.x + 0.24 * k, cz: PK.z - 0.14 * k,
  r: 7.5 - 1.02 * k,
  y: 0.2 + 1.28 * k,
  sy: k === 5 ? 0.8 : 1.46,
});
const tierTop = (k) => tierBase(k).y + tierBase(k).sy;

// Freeze a record list in place (elements + array) while keeping the element
// type inferable — `Object.freeze(list.map(Object.freeze))` collapses to
// Readonly<unknown> under checkJs and breaks downstream property access.
function deepFreeze(list) {
  for (const it of list) Object.freeze(it);
  return Object.freeze(list);
}

const PAL = {
  obsidian: "#141218", basalt: "#221f26", slate: "#35303a", tuff: "#5a3b30", sand: "#1b1a20",
  crust: "#4a1f1a", ember: "#e86a2c", amber: "#f59e0b", core: "#fde68a", gold: "#fbbf24",
  foam: "#7ca6b4", drift: "#4c372b", fern: "#2d5a3c", ash: "#8d8798", ice: "#5d6b7a",
};

// ---------------------------------------------------------------------------
// Seam resolution (pure: the caller passes the search string in).
// ---------------------------------------------------------------------------
export function resolveVolcanoSeason(name) {
  if (typeof name !== "string") return null;
  const up = name.trim().toUpperCase();
  return VOLCANO_SEASONS.includes(up) ? up : null;
}

export function volcanoSeasonFromSearch(search) {
  if (typeof search !== "string" || !search) return null;
  let q = search;
  if (q.startsWith("?")) q = q.slice(1);
  if (q.startsWith("#")) return null;                 // a fragment is not a query
  const value = new URLSearchParams(q).get("volcanoSeason");
  return resolveVolcanoSeason(value);
}

export function resolveSeamSeason(explicit, search) {
  const fromCtx = resolveVolcanoSeason(explicit);
  if (fromCtx) return fromCtx;
  const fromUrl = volcanoSeasonFromSearch(search);
  if (fromUrl) return fromUrl;
  return DEFAULT_VOLCANO_SEASON;
}

// ---------------------------------------------------------------------------
// Geometry helpers — deterministic, no RNG, no clocks.
// ---------------------------------------------------------------------------
const r2 = (v) => Math.round(v * 100) / 100;
const pt = (x, y, z) => ({ x: r2(x), y: r2(y), z: r2(z) });
// A point on a tier lip at azimuth az, inset toward the cone axis so beds
// always sit on the hex top regardless of the tier yaw.
const lip = (k, az, inset = 0.8) => {
  const t = tierBase(k);
  return { x: t.cx + Math.cos(az) * t.r * inset, z: t.cz + Math.sin(az) * t.r * inset, y: tierTop(k) };
};
const hexRec = (x, y, z, sx, sy, sz, color, yaw, tag) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: r2(sy), sz: r2(sz), color, yaw: r2(yaw || 0), tag });
const stoneRec = (x, y, z, sx, sy, sz, color, tag, yaw = 0) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: r2(sy), sz: r2(sz), color, yaw: r2(yaw), tag });
const foamRec = (x, y, z, sx, sz, color, tag) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: 0.06, sz: r2(sz), color, yaw: 0, tag });
const magmaRec = (x, y, z, sx, sy, sz, color, tag) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: r2(sy), sz: r2(sz), color, tag });
const ventRec = (x, y, z, sx, sy, sz, kind, tag) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: r2(sy), sz: r2(sz), kind, tag });
const waterRec = (x, y, z, sx, sz, kind, tag) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: 0.06, sz: r2(sz), kind, tag: tag || "" });
// Lanterns default to the quiet "torch" kind — the rig only gives the
// lighthouse-style orbiting mist to kind "beacon" (coast beacons get it).
const lanternRec = (x, y, z, sx, sy, tag, kind = "torch") => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: r2(sy), sz: r2(sx), kind, color: PAL.gold, tag });
const floraRec = (x, y, z, sx, sy, sz, color, tag) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sy: r2(sy), sz: r2(sz), color, tag });
const capRec = (x, y, z, sx, sz, id, tier) => ({ x: r2(x), y: r2(y), z: r2(z), sx: r2(sx), sz: r2(sz), id, tier });

// The channel plan — one connected ribbon: rim notch -> three switchback
const TRAVERSE_AZ = {
  upper: [0.40, 0.675, 0.95],       // tier 4 lip, sweep S
  mid: [0.95, 0.625, 0.30],         // tier 3 lip, sweep back N
  lower: [0.30, 0.60, 0.90, 1.20],  // tier 2 lip, sweep S again
  base: [1.20, 1.30],               // tier 1 lip, short run to the shelf
};
const headPt = pt(CRATER.x + Math.cos(NOTCH_AZ) * 2.55, tierTop(5) - 0.06, CRATER.z + Math.sin(NOTCH_AZ) * 2.55);
const upperEntry = lip(4, TRAVERSE_AZ.upper[0]);
const upperEnd = lip(4, TRAVERSE_AZ.upper.at(-1));
const midEntry = lip(3, TRAVERSE_AZ.mid[0]);
const midEnd = lip(3, TRAVERSE_AZ.mid.at(-1));
const lowerEntry = lip(2, TRAVERSE_AZ.lower[0]);
const lowerEnd = lip(2, TRAVERSE_AZ.lower.at(-1));
const baseEntry = lip(1, TRAVERSE_AZ.base[0]);
const baseEnd = lip(1, TRAVERSE_AZ.base.at(-1));
const mouthPt = { x: PK.x + Math.cos(1.28) * 6.9, z: PK.z + Math.sin(1.28) * 6.9, y: tierTop(0) };
// Delta apron rows: mouth -> flare toe -> shelf -> arc junction.
const APRON_ROWS = [
  { x: -21.6, y: 1.58, z: -12.4, w: 1.6 },
  { x: -20.9, y: 1.2, z: -12.0, w: 2.0 },
  { x: -20.0, y: 0.8, z: -11.7, w: 2.4 },
  { x: -19.2, y: 0.42, z: -11.4, w: 2.6 },
  { x: -18.6, y: 0.28, z: -11.3, w: 2.2 },
];
const apronEnd = { x: -18.6, y: 0.28, z: -11.3 };
// The curved shore: a gentle arc hugging the shelf's SE edge, from the south
// beach around to the inlet north of the east shoulder cliff. This is the
// NEW shoreline; VOLCANO_SHORELINE_OLD records the fossil rectangular edge.
const SHORE_ARC = [
  { x: -21.2, z: -10.8 },
  { x: -19.6, z: -11.4 },
  { x: -18.2, z: -12.9 },
  { x: -17.4, z: -14.6 },
  { x: -17.2, z: -16.8 },
  { x: -17.7, z: -19.0 },
];
const shoreRunEnd = { x: -17.7, y: 0.24, z: -19.0 };
// Quiet blue water gap: open inlet east of the arc, beside the hot path.
const GAP = { x: -15.9, z: -16.2, r: 1.9 };

// ---------------------------------------------------------------------------
// worm#189 (K3) — the tongue centerline: ONE connected descending flow from
// the spillway head to the sea off the new lobe. The cone section reuses the
// exact K1 autumn-tongue waypoints (buildChannel's `path`), so the live flow
// joins the baked channel without a seam (pinned in test/volcano-tongue).
// Resampled at a fixed arc step with per-point XZ normals: the TONGUE_EAST/
// SOUTH/WEST renewal modules shift the ribbon laterally within its bed, so
// consecutive cycles read as renewed ribbons and the previous cycle's cooled
// shelf (last_shelf) rests beside the new one.
// ---------------------------------------------------------------------------
const TONGUE_STEP = 0.4;
const TONGUE_WAYPOINTS = (() => {
  const cone = [
    headPt, upperEntry, ...TRAVERSE_AZ.upper.slice(1).map((a) => lip(4, a)),
    midEntry, ...TRAVERSE_AZ.mid.slice(1).map((a) => lip(3, a)),
    lowerEntry, ...TRAVERSE_AZ.lower.slice(1).map((a) => lip(2, a)),
    baseEntry, { x: mouthPt.x, y: mouthPt.y, z: mouthPt.z },
  ];
  const wp = cone.map((p) => ({ x: r2(p.x), y: r2(p.y + 0.02), z: r2(p.z), seg: "cone" }));
  for (const row of APRON_ROWS) wp.push({ x: r2(row.x), y: r2(row.y + 0.02), z: r2(row.z), seg: "delta" });
  // Shore: apron toe -> lobe tip along the rebuilt coast (lobe tops + 0.02 —
  // the flow rides the new land out to its seaward edge).
  wp.push({ x: -17.9, y: 0.28, z: -11.8, seg: "shore" });
  wp.push({ x: -17.0, y: 0.24, z: -12.3, seg: "shore" });
  wp.push({ x: -16.4, y: 0.12, z: -11.95, seg: "shore" });
  wp.push({ x: -15.9, y: 0.02, z: -11.9, seg: "shore" });
  // Sea: the flow enters the water off the lobe — the steam contact point,
  // clear of the quiet gap (pinned in the tests).
  wp.push({ x: -15.3, y: -0.5, z: -11.7, seg: "sea" });
  return wp;
})();

// worm#189 (K3) — cone wall projection, inlined because this module is a leaf
// (no imports). K1's channel lays its lip waypoints at 0.8*r from the tier
// axis; on the lower cone that ring sits inside the tier-above prism's
// footprint, so a flow band centered on the authored path renders buried in
// the cone body — invisible from every angle (the solid prism is in front of
// it; not occlusion). These push a buried point radially out onto its
// enclosing prism's visible wall. K1 geometry is untouched; only the live
// flow's rendered position moves. The shift is baked per-point in
// buildTonguePath and interpolated by tonguePathPoint. Pure geometry.

/** Hex boundary radius at angle phi for a circumradius-R hex yawed by `yaw`. */
function hexBoundary(R, yaw, phi) {
  const seg = Math.PI / 3;
  let d = (((phi - yaw) % seg) + seg) % seg;
  if (d > seg / 2) d -= seg;
  return (R * Math.cos(Math.PI / 6)) / Math.cos(d);
}

/**
 * A solid hex prism as buildTiers emits it (hexRec shape): base-anchored,
 * tapered, yawed. Only the geometry fields are read here.
 * @typedef {Object} Prism
 * @property {number} x @property {number} y @property {number} z
 * @property {number} sx @property {number} sy @property {number} sz
 * @property {number} yaw @property {string} [tag]
 */

/** Circumradius of a base-anchored prism at height y, or null outside [y, y+sy]. */
function prismRadiusAt(h, y) {
  const u = (y - h.y) / h.sy;
  return u < 0 || u > 1 ? null : (0.62 - 0.12 * u) * h.sx;
}

/**
 * Outward XZ shift carrying P onto the enclosing prism's wall (+eps), or
 * {x:0,z:0} when already clear. Lowest tier first: at any height the lowest
 * containing prism is the widest, so one push clears every prism at that
 * height; the short loop guards the offset-axis/yaw edge cases. eps seats the
 * 0.8-wide band half-proud of the facet — the same read the traverse beds give.
 * @param {{x:number,y:number,z:number}} P @param {readonly Prism[]} tiers @param {number} [eps]
 * @returns {{x:number,z:number}}
 */
function wallShift(P, tiers, eps = 0.12) {
  let x = P.x,
    z = P.z;
  for (let iter = 0; iter < 4; iter++) {
    let host = null,
      hostR = 0;
    for (const h of tiers) {
      const R = prismRadiusAt(h, P.y);
      if (R === null) continue;
      const dx = x - h.x,
        dz = z - h.z,
        r = Math.hypot(dx, dz);
      if (r <= 1e-9 || r <= hexBoundary(R, h.yaw, Math.atan2(dz, dx))) {
        host = h;
        hostR = R;
        break;
      }
    }
    if (!host) break;
    const dx = x - host.x,
      dz = z - host.z,
      phi = Math.atan2(dz, dx);
    const rr = hexBoundary(hostR, host.yaw, phi) + eps;
    x = host.x + Math.cos(phi) * rr;
    z = host.z + Math.sin(phi) * rr;
  }
  return { x: x - P.x, z: z - P.z };
}

function buildTonguePath(waypoints, step) {
  const segLen = [];
  let total = 0;
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1],
      b = waypoints[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    segLen.push(L);
    total += L;
  }
  // Per-waypoint XZ normals: adjacent segment directions averaged and turned
  // a quarter turn, so a lateral offset follows the ribbon around the
  // switchbacks instead of cutting corners.
  const normals = waypoints.map((w, i) => {
    let nx = 0,
      nz = 0;
    const dir = (a, b) => {
      const dx = b.x - a.x,
        dz = b.z - a.z,
        l = Math.hypot(dx, dz);
      if (l > 1e-9) {
        nx -= dz / l;
        nz += dx / l;
      }
    };
    if (i > 0) dir(waypoints[i - 1], w);
    if (i < waypoints.length - 1) dir(w, waypoints[i + 1]);
    const l = Math.hypot(nx, nz);
    return l > 1e-9 ? { nx: nx / l, nz: nz / l } : { nx: 0, nz: 0 };
  });
  const points = [];
  const emit = (x, y, z, nx, nz, seg, cum) =>
    points.push({ x: r2(x), y: r2(y), z: r2(z), nx: r2(nx), nz: r2(nz), seg, f: cum / total });
  let cum = 0;
  emit(waypoints[0].x, waypoints[0].y, waypoints[0].z, normals[0].nx, normals[0].nz, waypoints[0].seg, 0);
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1],
      b = waypoints[i],
      L = segLen[i - 1];
    const n = Math.max(1, Math.ceil(L / step));
    for (let j = 1; j <= n; j++) {
      const k = j / n;
      let nx = normals[i - 1].nx + (normals[i].nx - normals[i - 1].nx) * k;
      let nz = normals[i - 1].nz + (normals[i].nz - normals[i - 1].nz) * k;
      const l = Math.hypot(nx, nz) || 1;
      cum += L / n;
      emit(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k, nx / l, nz / l, b.seg, cum);
    }
  }
  // Kill the float accumulation on the final f (cum can land at 1+2e-16).
  points[points.length - 1].f = 1;
  // Lift pass (worm#189 K3): the flow band rides ON TOP of whatever channel
  // geometry covers it. Traverse beds top out at y-0.08 and the band's
  // 0.08 half-height already clears them, but tier drops are thick slabs
  // whose top reaches (from.y+to.y)/2+0.2 — a band centered on the raw path
  // would be buried inside the riser at every drop. Each point gets the
  // minimum lift that puts its top 0.02 above the covering slab, so the
  // tongue reads continuous: seated on the beds, cascading over the risers.
  const covers = buildChannel("AUTUMN_OVERFLOW").stones;
  for (const p of points) {
    let top = -Infinity;
    for (const s of covers) {
      if (Math.abs(p.x - s.x) > (s.sx + 0.3) / 2 || Math.abs(p.z - s.z) > (s.sz + 0.3) / 2) continue;
      // Pose stone records are BASE-y (decor bakes stones with centered=true;
      // the hex/cone geos are pre-translated to base-anchored): top = y + sy.
      const sTop = s.y + s.sy,
        sBot = s.y;
      // Only slabs the raw band actually intersects can lift it: the
      // switchback wraps the cone, so an upper tier's bed passes directly
      // overhead in XZ — a ceiling, not a floor, and must not yank the band
      // two units up onto it. The 0.1 probe half-height widens the raw
      // 0.16-tall band enough to catch slab edges flush with the band top.
      if (sBot >= p.y + 0.1 || sTop <= p.y - 0.1) continue;
      if (sTop > top) top = sTop;
    }
    // Band center rides the covering top (half-seated, half-proud — the same
    // 0.08 protrusion the traverse beds give), so drops read as cascades.
    p.lift = top > p.y ? r2(top - p.y) : 0;
  }
  // K3 wall projection: K1's 0.8r lip ring sits inside the tier-above prism on
  // the lower cone, so a band centered on the authored path renders buried in
  // the cone body (invisible — the solid prism is in front of it, not occlusion).
  // Shift buried points outward onto the enclosing prism's visible wall, checked
  // at the rendered height (raw y + lift). K1 geometry is untouched; only the
  // live flow's rendered position moves. Stored per-point so raw x/z stay put
  // (the K1 anchor match holds) and interpolated by tonguePathPoint.
  const tiers = buildTiers("AUTUMN_OVERFLOW");
  for (const p of points) {
    const s = wallShift({ x: p.x, y: p.y + p.lift, z: p.z }, tiers);
    p.shiftX = s.x;
    p.shiftZ = s.z;
  }
  return Object.freeze({ length: total, step, points: deepFreeze(points) });
}
export const VOLCANO_TONGUE_PATH = buildTonguePath(TONGUE_WAYPOINTS, TONGUE_STEP);

/**
 * A point on the tongue centerline at arc fraction f (0 = spillway head,
 * 1 = the sea terminus), shifted `lateral` units along the local bed normal.
 * Mutates and returns `out` — allocation-free for per-frame sampling.
 * @param {number} f @param {{x:number,y:number,z:number}} out @param {number} [lateral]
 * @returns {{x:number,y:number,z:number}}
 */
export function tonguePathPoint(f, out, lateral = 0) {
  const points = VOLCANO_TONGUE_PATH.points;
  const t = f < 0 ? 0 : f > 1 ? 1 : f;
  let i = 0;
  while (i < points.length - 2 && points[i + 1].f < t) i++;
  const a = points[i],
    b = points[i + 1];
  const span = b.f - a.f;
  const k = span > 1e-12 ? (t - a.f) / span : 0;
  const nx = a.nx + (b.nx - a.nx) * k,
    nz = a.nz + (b.nz - a.nz) * k;
  // Re-normalize: interpolating two unit normals across a bend shortens the
  // chord, and the lateral offset must stay a true perpendicular distance.
  const l = Math.hypot(nx, nz) || 1;
  // K3 wall projection: interpolate the per-point outward shift so buried
  // sections render on the visible cone wall (shiftX/shiftZ are 0 where the
  // authored point already clears every prism). Y is untouched — the flow
  // still descends; the shift is purely radial-out.
  const sx = (a.shiftX || 0) + ((b.shiftX || 0) - (a.shiftX || 0)) * k;
  const sz = (a.shiftZ || 0) + ((b.shiftZ || 0) - (a.shiftZ || 0)) * k;
  out.x = a.x + (b.x - a.x) * k + (nx / l) * lateral + sx;
  // y carries the per-point lift (see buildTonguePath): interpolated like the
  // position so the band rides the covering surface instead of sinking into
  // tier risers. Lateral offsets never change y — the flow still descends.
  out.y = a.y + (b.y - a.y) * k + (a.lift || 0) + ((b.lift || 0) - (a.lift || 0)) * k;
  out.z = a.z + (b.z - a.z) * k + (nz / l) * lateral + sz;
  return out;
}

export const VOLCANO_CHANNEL_SEGMENTS = deepFreeze([
  { id: "SPILLWAY_HEAD", name: "SPILLWAY_HEAD", bay: "OVERFLOW_FLANK", order: 0, from: headPt, to: { x: upperEntry.x, y: upperEntry.y, z: upperEntry.z } },
  { id: "SWITCHBACK_UPPER", name: "SWITCHBACK_UPPER", bay: "OVERFLOW_FLANK", order: 1, from: { x: upperEntry.x, y: upperEntry.y, z: upperEntry.z }, to: { x: upperEnd.x, y: upperEnd.y - 1.28, z: upperEnd.z } },
  { id: "SWITCHBACK_MID", name: "SWITCHBACK_MID", bay: "OVERFLOW_FLANK", order: 2, from: { x: upperEnd.x, y: upperEnd.y - 1.28, z: upperEnd.z }, to: { x: midEnd.x, y: midEnd.y - 1.28, z: midEnd.z } },
  { id: "SWITCHBACK_LOWER", name: "SWITCHBACK_LOWER", bay: "OVERFLOW_FLANK", order: 3, from: { x: midEnd.x, y: midEnd.y - 1.28, z: midEnd.z }, to: { x: lowerEnd.x, y: lowerEnd.y - 1.28, z: lowerEnd.z } },
  { id: "BASE_RUN", name: "BASE_RUN", bay: "OVERFLOW_FLANK", order: 4, from: { x: lowerEnd.x, y: lowerEnd.y - 1.28, z: lowerEnd.z }, to: { x: mouthPt.x, y: mouthPt.y, z: mouthPt.z } },
  { id: "DELTA_APRON", name: "DELTA_APRON", bay: "SHORE_PATH", order: 5, from: { x: mouthPt.x, y: mouthPt.y, z: mouthPt.z }, to: { x: apronEnd.x, y: apronEnd.y, z: apronEnd.z } },
  { id: "SHORE_RUN", name: "SHORE_RUN", bay: "SHORE_PATH", order: 6, from: { x: apronEnd.x, y: apronEnd.y, z: apronEnd.z }, to: shoreRunEnd },
]);

// The permanent fossil flow: one old cooled ribbon on the SW flank, identical
export const FOSSIL_SCAR = Object.freeze({
  id: "FOSSIL_SCAR", name: "FOSSIL_SCAR", bay: "OVERFLOW_FLANK",
  waypoints: Object.freeze([
    pt(lip(4, 2.60).x, lip(4, 2.60).y, lip(4, 2.60).z),
    pt(lip(3, 2.55).x, lip(3, 2.55).y, lip(3, 2.55).z),
    pt(lip(2, 2.50).x, lip(2, 2.50).y, lip(2, 2.50).z),
    pt(lip(1, 2.60).x, lip(1, 2.60).y, lip(1, 2.60).z),
    pt(lip(0, 2.55).x, lip(0, 2.55).y, lip(0, 2.55).z),
  ]),
});

// Named terrace caps for K3 (ash/snow caps ride these lips).
export const VOLCANO_TERRACE_CAPS = deepFreeze([
  capRec(CRATER.x + Math.cos(0.9) * 2.0, tierTop(5), CRATER.z + Math.sin(0.9) * 2.0, 1.5, 1.2, "TERRACE_CAP_NOTCH", 5),
  capRec(...(() => { const p = lip(4, 1.15); return [p.x, p.y, p.z, 1.6, 1.1]; })(), "TERRACE_CAP_UPPER", 4),
  capRec(...(() => { const p = lip(3, 1.25); return [p.x, p.y, p.z, 1.8, 1.2]; })(), "TERRACE_CAP_MID", 3),
  capRec(...(() => { const p = lip(2, 1.45); return [p.x, p.y, p.z, 2.0, 1.3]; })(), "TERRACE_CAP_LOWER", 2),
  capRec(lip(0, 1.28).x, lip(0, 1.28).y, lip(0, 1.28).z, 2.2, 1.4, "TERRACE_CAP_DELTA", 0),
]);

// Old (fossil) shoreline: the shelf's rectangular east edge before the
// overflow rebuilt the coast as an arc. New shoreline = the per-pose arc.
export const VOLCANO_SHORELINE_OLD = deepFreeze([
  pt(-17.4, SHELF_TOP, -19.5), pt(-17.4, SHELF_TOP, -15.5), pt(-17.4, SHELF_TOP, -11.5),
]);

// Beacon sockets for K4: the pier lamp line + the new-coast beacon line.
export const VOLCANO_BEACON_SOCKETS = deepFreeze([
  ...[20.5, 22.3, 23.7, 25.3, 28.3, 29.3].map((x, i) =>
    Object.freeze({ id: `BEACON_SOCKET_PIER_S${i + 1}`, name: `PIER_S${i + 1}`, x: r2(x), y: 0.45, z: 9.75, line: "pier" })),
  ...[20.6, 22.9, 25.0, 26.6, 28.2, 30.4].map((x, i) =>
    Object.freeze({ id: `BEACON_SOCKET_PIER_N${i + 1}`, name: `PIER_N${i + 1}`, x: r2(x), y: 0.45, z: 11.45, line: "pier" })),
  ...SHORE_ARC.slice(1, 5).map((p, i) =>
    Object.freeze({ id: `BEACON_SOCKET_COAST${i + 1}`, name: `COAST${i + 1}`, x: r2(p.x - 0.4), y: SHELF_TOP, z: r2(p.z), line: "coast" })),
]);

// Pose builders — one per season. Each returns the full frozen record set the
function buildTiers(season) {
  const dark = season === "WINTER_CRUST";
  const hexes = [];
  for (let k = 0; k < 6; k++) {
    const t = tierBase(k);
    // Winter crusts the cone a touch wider and darker; autumn swells the two
    // middle tiers that feed the overflow lobe.
    let r = t.r;
    if (dark) r *= 1.02;
    if (season === "AUTUMN_OVERFLOW" && (k === 2 || k === 3)) r *= 1.03;
    const color = dark
      ? (k % 2 ? PAL.obsidian : PAL.basalt)
      : (k % 2 ? PAL.basalt : PAL.slate);
    hexes.push(hexRec(t.cx, t.y, t.cz, r * 2, t.sy, r * 2, color, k * 0.26, "tier"));
  }
  return hexes;
}

function buildRim(season) {
  const hexes = [];
  const halfWidth = { SPRING_RUNOFF: 0.30, SUMMER_PRESSURE: 0.52, AUTUMN_OVERFLOW: 0.44, WINTER_CRUST: 0.22 }[season];
  for (let k = 0; k < 7; k++) {
    const ang = (k / 7) * TAU + 0.4;
    // The notch: rim hex 0 (az 0.4, harbor-facing) is removed in every pose;
    // summer additionally lowers hex 1 into a split horn.
    if (k === 0) continue;
    const lowered = season === "SUMMER_PRESSURE" && k === 1;
    const sy = lowered ? 0.62 : 1.15;
    hexes.push(hexRec(
      CRATER.x + Math.cos(ang) * 2.3, 7.3, CRATER.z + Math.sin(ang) * 2.3,
      0.85, sy, 0.85, k % 2 ? PAL.obsidian : PAL.basalt, ang, lowered ? "horn" : "rim"));
  }
  if (season === "WINTER_CRUST") {
    // The crust fill: a low dark hex partially closing the notch.
    hexes.push(hexRec(CRATER.x + Math.cos(NOTCH_AZ) * 2.3, 7.3, CRATER.z + Math.sin(NOTCH_AZ) * 2.3,
      0.85, 0.42, 0.85, PAL.obsidian, NOTCH_AZ, "crustFill"));
  }
  return { hexes, halfWidth };
}

function buildChannel(season) {
  const stones = [];
  const magma = [];
  const bedW = 1.15;
  // Traverse beds + turn connectors, segment by segment.
  const runLip = (k, azs, y, tag) => {
    for (let i = 0; i < azs.length; i++) {
      const p = lip(k, azs[i]);
      stones.push(stoneRec(p.x, y - 0.16, p.z, bedW + 0.35, 0.16, bedW + 0.35, PAL.crust, tag));
      if (i < azs.length - 1) {
        // Ribbon between waypoints so the channel reads continuous, not steppy.
        const q = lip(k, azs[i + 1]);
        stones.push(stoneRec((p.x + q.x) / 2, y - 0.16, (p.z + q.z) / 2,
          Math.abs(q.x - p.x) + 0.7, 0.16, Math.abs(q.z - p.z) + 0.7, PAL.crust, tag));
      }
    }
  };
  const drop = (from, to, tag) => {
    stones.push(stoneRec((from.x + to.x) / 2, to.y + 0.1, (from.z + to.z) / 2,
      Math.abs(to.x - from.x) + 0.8, from.y - to.y + 0.2, Math.abs(to.z - from.z) + 0.8, PAL.crust, tag));
  };
  // SPILLWAY_HEAD: rim gap -> tier-4 entry.
  stones.push(stoneRec(headPt.x, headPt.y - 0.16, headPt.z, 1.3, 0.16, 1.3, PAL.crust, "bed"));
  drop(headPt, upperEntry, "bed");
  // Traverses (each segment ends with its drop to the next tier lip).
  runLip(4, TRAVERSE_AZ.upper, upperEntry.y, "bed");
  drop(upperEnd, midEntry, "bed");
  runLip(3, TRAVERSE_AZ.mid, midEntry.y, "bed");
  drop(midEnd, lowerEntry, "bed");
  runLip(2, TRAVERSE_AZ.lower, lowerEntry.y, "bed");
  drop(lowerEnd, baseEntry, "bed");
  runLip(1, TRAVERSE_AZ.base, baseEntry.y, "bed");
  drop(baseEnd, { x: mouthPt.x, y: mouthPt.y, z: mouthPt.z }, "bed");
  // Mouth basin: the bed the tongue lands on before the apron takes over.
  stones.push(stoneRec(mouthPt.x, mouthPt.y - 0.16, mouthPt.z, 1.2, 0.16, 1.2, PAL.crust, "bed"));
  // Revetment walls flanking the lower traverse (the legible mid-slope cut).
  for (const az of [0.45, 0.75, 1.05]) {
    const p = lip(2, az);
    const side = az < 0.75 ? 1 : -1;
    stones.push(stoneRec(p.x + side * 0.75, p.y - 0.1, p.z + side * 0.35, 0.3, 0.42, 1.0, PAL.slate, "revetment"));
  }
  // Per-season glow on the connected beds.
  if (season === "SPRING_RUNOFF" || season === "SUMMER_PRESSURE") {
    // Head cracks only — the spillway stays dark below the notch.
    magma.push(magmaRec(headPt.x, headPt.y + 0.02, headPt.z, 0.7, 0.09, 0.7, PAL.ember, "head"));
    if (season === "SPRING_RUNOFF") {
      const p = lip(4, 0.675);
      magma.push(magmaRec(p.x, p.y - 0.02, p.z, 0.55, 0.08, 0.55, PAL.ember, "head"));
    }
  }
  if (season === "AUTUMN_OVERFLOW") {
    // The restrained graded tongue: bright at the head, ember at the mouth,
    // every anchor riding a bed waypoint (contact-pinned in the tests).
    const path = [headPt, upperEntry, ...TRAVERSE_AZ.upper.slice(1).map((a) => lip(4, a)),
      midEntry, ...TRAVERSE_AZ.mid.slice(1).map((a) => lip(3, a)),
      lowerEntry, ...TRAVERSE_AZ.lower.slice(1).map((a) => lip(2, a)),
      baseEntry, { x: mouthPt.x, y: mouthPt.y, z: mouthPt.z }];
    const n = path.length;
    for (let i = 0; i < n; i++) {
      const p = path[i];
      const heat = 1 - i / (n - 1);
      const color = heat > 0.7 ? PAL.core : heat > 0.4 ? PAL.amber : PAL.ember;
      magma.push(magmaRec(p.x, p.y + 0.02, p.z, 0.62, 0.09, 0.62, color, "tongue"));
    }
  }
  if (season === "WINTER_CRUST") {
    // One faint ember at the head; the rest of the channel is dark crust.
    magma.push(magmaRec(headPt.x, headPt.y + 0.02, headPt.z, 0.5, 0.07, 0.5, "#8a2f16", "head"));
  }
  return { stones, magma };
}

function buildDelta(season) {
  const stones = [];
  const magma = [];
  const water = [];
  const rows = season === "SUMMER_PRESSURE" || season === "WINTER_CRUST" ? APRON_ROWS.slice(0, 3) : APRON_ROWS;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const color = season === "WINTER_CRUST" ? PAL.obsidian
      : season === "SUMMER_PRESSURE" ? PAL.slate
      : season === "AUTUMN_OVERFLOW" ? PAL.crust : PAL.crust;
    stones.push(stoneRec(row.x, row.y - 0.14, row.z, row.w, 0.14, row.w * 0.72, color, "apron"));
    // Fan toes spreading down-slope.
    const toes = season === "SUMMER_PRESSURE" ? 2 : 3;
    for (let t = 0; t < toes; t++) {
      const off = (t - (toes - 1) / 2) * 0.55;
      stones.push(stoneRec(row.x + off, row.y - 0.2, row.z + 0.55 + t * 0.12, 0.5, 0.12, 0.42,
        season === "WINTER_CRUST" ? PAL.basalt : PAL.crust, "apron"));
    }
    if (season === "AUTUMN_OVERFLOW" && i >= 2) {
      magma.push(magmaRec(row.x, row.y + 0.02, row.z, 0.8, 0.08, 0.6, i === 2 ? PAL.amber : PAL.ember, "delta"));
    }
    if (season === "SPRING_RUNOFF" && i === rows.length - 1) {
      water.push(waterRec(row.x, row.y - 0.06, row.z + 0.3, row.w * 0.6, 0.5, "sea", "runoff"));
    }
  }
  // Dry cracked fan stones (summer) — pale, cold, no glow.
  if (season === "SUMMER_PRESSURE") {
    for (let i = 0; i < 5; i++) {
      const p = APRON_ROWS[1];
      stones.push(stoneRec(p.x - 0.6 + i * 0.42, p.y - 0.02, p.z + 0.35, 0.34, 0.1, 0.3, PAL.tuff, "crack"));
    }
  }
  // Skirts under any fan/crack stone that floats over the flat shelf: rows
  // beyond the tier-0 footprint need a column down to the shelf top so the
  // apron reads as built ground, not hovering slabs.
  const n = stones.length;
  for (let i = 0; i < n; i++) {
    const s = stones[i];
    if (s.tag !== "apron" && s.tag !== "crack") continue;
    if (s.y <= 0.3) continue; // close enough to the shelf to read seated
    if (Math.hypot(s.x - PK.x, s.z - PK.z) <= 7.6) continue; // still on tier-0 hex
    stones.push(stoneRec(s.x, SHELF_TOP, s.z, s.sx * 0.85, s.y - SHELF_TOP, s.sz * 0.85, PAL.obsidian, s.tag));
  }
  return { stones, magma, water };
}

function buildShore(season) {
  const stones = [];
  const foams = [];
  const waters = [];
  // Beach + revetment along the new curved arc. Beach stones whose footprint
  // overhangs the shelf edge (east x=-17.4 / south z=-10.5) get a skirt down
  // to the seabed so no slab floats over the water.
  for (let i = 0; i < SHORE_ARC.length; i++) {
    const p = SHORE_ARC[i];
    stones.push(stoneRec(p.x, SHELF_TOP - 0.1, p.z, 1.5, 0.12, 1.1,
      season === "WINTER_CRUST" ? PAL.basalt : PAL.slate, "beach"));
    if (p.x + 0.75 > -17.4 || p.z + 0.55 > -10.5) {
      stones.push(stoneRec(p.x, -0.52, p.z, 1.2, 0.62, 0.9, PAL.basalt, "beach"));
    }
  }
  // The foam line rides the waterline OUTSIDE the shelf (never buried in it):
  // south-edge foams sit just past z=-10.5, east-edge foams just past x=-17.4.
  // Arc point 4 is the gap headland — the inlet stays calm, no foam there.
  const foamLine = [
    [-20.9, -10.3], [-19.3, -10.35], [-17.15, -12.9], [-17.1, -14.6], [-17.15, -19.0],
  ];
  const perSeason = {
    SPRING_RUNOFF: [...foamLine, [-22.5, -10.35]],
    SUMMER_PRESSURE: foamLine.slice(0, 4),
    AUTUMN_OVERFLOW: [...foamLine, [-15.7, -11.5], [-16.3, -11.35]],
    WINTER_CRUST: [foamLine[0], foamLine[1], foamLine[2], [-16.0, -11.8], foamLine[4]],
  }[season];
  for (let i = 0; i < perSeason.length; i++) {
    const [fx, fz] = perSeason[i];
    foams.push(foamRec(fx, -0.47, fz, 1.5, 0.6, i % 2 ? PAL.foam : "#8fb6c2", "foamArc"));
  }
  // Winter: the dark stepped shelf — two low crust steps seaward of the arc's
  // south half (away from the gap), reading as terraces even in grayscale.
  // Skirts carry them down to the seabed (they overhang the shelf edge).
  if (season === "WINTER_CRUST") {
    stones.push(stoneRec(-17.0, 0.02, -12.6, 1.6, 0.18, 1.2, PAL.obsidian, "step"));
    stones.push(stoneRec(-17.0, -0.52, -12.6, 1.3, 0.54, 1.0, PAL.basalt, "step"));
    stones.push(stoneRec(-16.4, -0.16, -12.0, 1.4, 0.16, 1.1, PAL.basalt, "step"));
    stones.push(stoneRec(-16.4, -0.52, -12.0, 1.1, 0.36, 0.9, PAL.obsidian, "step"));
  }
  // Autumn: the protruding lobe — new land pushing the coast east/southeast
  let lobeStones = [];
  if (season === "AUTUMN_OVERFLOW" || season === "WINTER_CRUST") {
    const cold = season === "WINTER_CRUST";
    lobeStones = [
      stoneRec(-17.0, 0.06, -12.4, 1.5, 0.16, 1.2, cold ? PAL.obsidian : PAL.crust, "lobe"),
      stoneRec(-16.4, -0.04, -12.0, 1.3, 0.14, 1.1, cold ? PAL.basalt : PAL.crust, "lobe"),
      stoneRec(-15.9, -0.12, -11.9, 1.1, 0.12, 1.0, cold ? PAL.obsidian : PAL.crust, "lobe"),
      stoneRec(-16.6, 0.02, -11.6, 0.6, 0.1, 0.5, cold ? PAL.basalt : PAL.tuff, "lobe"),
      stoneRec(-17.0, -0.52, -12.4, 1.2, 0.58, 1.0, PAL.obsidian, "lobe"),
      stoneRec(-16.4, -0.52, -12.0, 1.0, 0.48, 0.9, PAL.basalt, "lobe"),
      stoneRec(-15.9, -0.52, -11.9, 0.9, 0.4, 0.8, PAL.obsidian, "lobe"),
      stoneRec(-16.6, -0.52, -11.6, 0.5, 0.54, 0.4, PAL.basalt, "lobe"),
    ];
    stones.push(...lobeStones);
  }
  // The quiet blue water gap: dark inlet slab + calm sea anchors, east of the
  // arc, never filled by hot geometry (pinned in the tests).
  stones.push(stoneRec(GAP.x, -0.545, GAP.z, GAP.r * 2, 0.06, GAP.r * 2, "#0e2836", "gapSlab"));
  waters.push(waterRec(GAP.x, -0.47, GAP.z, GAP.r * 1.5, GAP.r * 1.5, "sea", "gap"));
  waters.push(waterRec(GAP.x + 0.5, -0.47, GAP.z + 0.6, GAP.r * 0.8, GAP.r * 0.8, "sea", "gap"));
  return { stones, foams, waters, lobeStones };
}

function buildSpringExtras(season) {
  // Steam gullies on the WEST flank (az ~3.7-3.9): narrow dark incisions with
  // steam vents at their heads. Fern terraces on the south lips beside the
  // channel. Only spring carries them.
  const vents = [];
  const stones = [];
  const flora = [];
  if (season !== "SPRING_RUNOFF") return { vents, stones, flora };
  const gullies = [
    { k: 3, az: 3.70 }, { k: 2, az: 3.80 }, { k: 1, az: 3.90 },
  ];
  for (const g of gullies) {
    const p = lip(g.k, g.az, 0.85);
    stones.push(stoneRec(p.x, p.y - 0.3, p.z, 0.5, 0.34, 0.5, PAL.obsidian, "gully"));
    // A short descending tongue of incision below the head, seated on the
    // lower tier lip (never floating between tiers).
    const q = lip(g.k - 1, g.az + 0.06, 0.85);
    stones.push(stoneRec((p.x + q.x) / 2, q.y - 0.1, (p.z + q.z) / 2, 0.42, 0.6, 0.42, PAL.obsidian, "gully"));
    vents.push(ventRec(p.x, p.y + 0.12, p.z, 0.34, 0.3, 0.34, "steam", "gullySteam"));
  }
  // Fresh fern terraces on the south lips — clear of the channel (az <= 1.3),
  // the terrace caps (az 1.15-1.45) and the ridge columns (az 2.15+).
  const terraces = [
    { k: 4, az: 1.60, n: 3 }, { k: 3, az: 1.75, n: 3 }, { k: 2, az: 1.90, n: 3 },
  ];
  for (const t of terraces) {
    const p = lip(t.k, t.az, 0.9);
    for (let i = 0; i < t.n; i++) {
      const off = (i - (t.n - 1) / 2) * 0.4;
      flora.push(floraRec(p.x + off, p.y, p.z + 0.3, 0.32, 0.42, 0.32, PAL.fern, "terraceFern"));
    }
  }
  return { vents, stones, flora };
}

function buildAutumnExtras(season) {
  // Ash banks flanking the notch head and the mid-slope turns (autumn only).
  const stones = [];
  if (season !== "AUTUMN_OVERFLOW") return { stones };
  const banks = [
    { x: headPt.x + 0.5, y: headPt.y - 0.1, z: headPt.z + 0.45 },
    { x: headPt.x - 0.15, y: headPt.y - 0.1, z: headPt.z + 0.7 },
    { x: upperEnd.x + 0.55, y: upperEnd.y - 0.1, z: upperEnd.z + 0.3 },
    { x: midEnd.x - 0.5, y: midEnd.y - 0.1, z: midEnd.z - 0.35 },
  ];
  for (const b of banks) {
    stones.push(stoneRec(b.x, b.y, b.z, 0.7, 0.34, 0.6, PAL.ash, "ash"));
    stones.push(stoneRec(b.x + 0.25, b.y - 0.06, b.z + 0.2, 0.45, 0.24, 0.42, "#9a93a8", "ash"));
  }
  return { stones };
}

function buildVents(season) {
  const vents = [];
  const thin = season === "WINTER_CRUST" ? 0.55 : 1.0;
  // Crater bowl glow floor (unchanged DNA: three heat-graded anchors).
  const craterGlow = [
    magmaRec(CRATER.x, tierTop(5) + 0.06, CRATER.z, 3.0, 0.14, 3.0, PAL.amber, "crater"),
    magmaRec(CRATER.x - 0.5, tierTop(5) + 0.1, CRATER.z - 0.5, 1.2, 0.12, 1.0, PAL.core, "crater"),
    magmaRec(CRATER.x + 0.7, tierTop(5) + 0.1, CRATER.z + 0.5, 0.9, 0.1, 1.3, PAL.core, "crater"),
  ];
  const craterVent = ventRec(CRATER.x, tierTop(5) + 0.5, CRATER.z, 2.3, 0.6, 2.3, "crater", "craterVent");
  const summitVent = ventRec(CRATER.x, tierTop(5) + 1.1, CRATER.z, 0.8 * thin, 0.8, 0.8 * thin, "steam", "summit");
  // Flank breakout: re-anchored onto a crust bed on the tier-1 lip so the glow
  // rides a surface (was floating 0.5 above the lip on main).
  const bp = { x: PK.x + 5.4, z: PK.z + 3.2 };
  const breakoutBed = stoneRec(bp.x, tierTop(1) - 0.16, bp.z, 0.9, 0.16, 0.9, PAL.crust, "bed");
  const breakoutGlow = magmaRec(bp.x, tierTop(1) + 0.02, bp.z, 0.6, 0.1, 0.6, PAL.ember, "breakout");
  const breakoutVent = ventRec(bp.x, tierTop(1) + 0.42, bp.z, 0.5, 0.35, 0.5, "crater", "breakoutVent");
  return { vents: [craterVent, summitVent, breakoutVent], magma: [...craterGlow, breakoutGlow], stones: [breakoutBed] };
}

function buildWinterBeacons(season) {
  const lanterns = [];
  const stones = [];
  if (season !== "WINTER_CRUST") return { lanterns, stones };
  // Lamp-lined pier: a post + quiet lamp at every pier socket (torches already
  // light four spots; the line fills the gaps so the pier reads continuous).
  for (const sk of VOLCANO_BEACON_SOCKETS) {
    if (sk.line !== "pier") continue;
    stones.push(stoneRec(sk.x, sk.y, sk.z, 0.1, 0.34, 0.1, PAL.drift, "beaconPost"));
    lanterns.push(lanternRec(sk.x, sk.y + 0.42, sk.z, 0.16, 0.2, "pierLamp"));
  }
  // The coast line: beacons open along the new shore (the epic's winter beat).
  for (const sk of VOLCANO_BEACON_SOCKETS) {
    if (sk.line !== "coast") continue;
    stones.push(stoneRec(sk.x, sk.y, sk.z, 0.14, 0.5, 0.14, PAL.obsidian, "beaconPost"));
    lanterns.push(lanternRec(sk.x, sk.y + 0.58, sk.z, 0.2, 0.26, "coastBeacon", "beacon"));
  }
  return { lanterns, stones };
}

// The fossil flow is identical through every pose: cold, dark, permanent —
// the one old ribbon the epic requires to stay visible in all four stills.
function buildFossil() {
  const stones = [];
  const wp = FOSSIL_SCAR.waypoints;
  for (let i = 0; i < wp.length; i++) {
    const w = wp[i];
    stones.push(stoneRec(w.x, w.y - 0.12, w.z, 0.95, 0.14, 0.72, i % 2 ? PAL.tuff : "#3a2a26", "fossil"));
    if (i % 2 === 0) stones.push(stoneRec(w.x + 0.3, w.y - 0.02, w.z + 0.25, 0.4, 0.1, 0.34, PAL.obsidian, "fossil"));
    if (i < wp.length - 1) {
      // Descending crust slab bridging the tier face between lip points —
      // the ribbon hugs the cone instead of floating between tiers.
      const q = wp[i + 1];
      stones.push(stoneRec((w.x + q.x) / 2, q.y, (w.z + q.z) / 2,
        Math.abs(q.x - w.x) + 0.6, w.y - q.y + 0.2, Math.abs(q.z - w.z) + 0.6,
        "#3a2a26", "fossil"));
    }
  }
  return { stones };
}

// Silhouette signatures — the grayscale contract, computed from the records.
const RIM_ORIGIN = CRATER;
const COAST_ORIGIN = { x: -19.5, z: -13.0 };
const BIN = TAU / 12;

function binIndex(az) {
  let a = az % TAU;
  if (a < 0) a += TAU;
  return Math.min(11, Math.floor(a / BIN));
}

function rimSignature(pose) {
  const sig = new Array(12).fill(7.0);
  const consider = (rec, top) => {
    const i = binIndex(Math.atan2(rec.z - RIM_ORIGIN.z, rec.x - RIM_ORIGIN.x));
    if (top > sig[i]) sig[i] = r2(top);
  };
  for (const h of pose.hexes) {
    if (h.tag === "tier") continue;
    if (dist2(h, RIM_ORIGIN) > 3.4) continue;
    consider(h, h.y + h.sy);
  }
  for (const s of pose.stones) {
    if (s.tag !== "sill" && s.tag !== "gullyCut" && s.tag !== "ash") continue;
    if (dist2(s, RIM_ORIGIN) > 3.4) continue;
    consider(s, s.y + s.sy);
  }
  return sig.map((v) => r2(v));
}

function coastSignature(pose) {
  const sig = new Array(12).fill(0);
  const consider = (rec) => {
    const dx = rec.x - COAST_ORIGIN.x, dz = rec.z - COAST_ORIGIN.z;
    const rad = Math.hypot(dx, dz);
    if (rad < 0.05) return;
    const i = binIndex(Math.atan2(dz, dx));
    if (rad > sig[i]) sig[i] = r2(rad);
  };
  for (const s of pose.stones) {
    if (["beach", "lobe", "step", "apron", "gapSlab"].includes(s.tag)) consider(s);
  }
  for (const f of pose.foams) if (f.tag === "foamArc") consider(f);
  return sig.map((v) => r2(v));
}

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// ---------------------------------------------------------------------------
// Pose assembly.
// ---------------------------------------------------------------------------
const POSE_CACHE = new Map();

export function volcanoPeakPose(season) {
  const named = resolveVolcanoSeason(season);
  if (!named) throw new RangeError(`unknown volcano season: ${String(season)}`);
  if (POSE_CACHE.has(named)) return POSE_CACHE.get(named);

  const hexes = [...buildTiers(named), ...buildRim(named).hexes];
  const rim = buildRim(named);
  const channel = buildChannel(named);
  const delta = buildDelta(named);
  const shore = buildShore(named);
  const spring = buildSpringExtras(named);
  const autumn = buildAutumnExtras(named);
  const winterBeacons = buildWinterBeacons(named);
  const ventSet = buildVents(named);
  const fossil = buildFossil();

  // Summer sill: a lowered bed across the notch gap (the split-rim floor).
  const stones = [
    ...channel.stones, ...ventSet.stones, ...delta.stones, ...shore.stones,
    ...spring.stones, ...autumn.stones, ...winterBeacons.stones, ...fossil.stones,
  ];
  if (named === "SUMMER_PRESSURE") {
    stones.push(stoneRec(CRATER.x + Math.cos(NOTCH_AZ) * 2.4, 6.86, CRATER.z + Math.sin(NOTCH_AZ) * 2.4,
      1.0, 0.14, 0.8, PAL.basalt, "sill"));
  }
  // Spring gully cut under the notch (the steam incision through the rim).
  if (named === "SPRING_RUNOFF") {
    stones.push(stoneRec(CRATER.x + Math.cos(NOTCH_AZ) * 2.5, 6.9, CRATER.z + Math.sin(NOTCH_AZ) * 2.5,
      0.8, 0.3, 0.7, PAL.obsidian, "gullyCut"));
  }

  const foams = shore.foams;
  const magma = [...ventSet.magma, ...channel.magma, ...delta.magma];
  const vents = [...ventSet.vents, ...spring.vents];
  const waters = [...shore.waters, ...delta.water];
  const flora = spring.flora;
  const lanterns = winterBeacons.lanterns;

  // Segments resolved with their bed counts (K3 reads names + nodes).
  const bedCount = (id) => {
    const seg = VOLCANO_CHANNEL_SEGMENTS.find((s) => s.id === id);
    let n = 0;
    for (const s of stones) {
      if (s.tag !== "bed" && s.tag !== "apron") continue;
      if (dist2(s, seg.from) <= dist2(seg.from, seg.to) + 1.2 || dist2(s, seg.to) <= dist2(seg.from, seg.to) + 1.2) n++;
    }
    return Math.max(2, n);
  };
  const segments = VOLCANO_CHANNEL_SEGMENTS.map((s) => Object.freeze({
    id: s.id, name: s.name, bay: s.bay, order: s.order,
    from: Object.freeze({ ...s.from }), to: Object.freeze({ ...s.to }),
    beds: bedCount(s.id),
  }));

  const pose = Object.freeze({
    season: named,
    hexes: deepFreeze(hexes),
    stones: deepFreeze(stones),
    foams: deepFreeze(foams),
    magma: deepFreeze(magma),
    vents: deepFreeze(vents),
    waters: deepFreeze(waters),
    lanterns: deepFreeze(lanterns),
    flora: deepFreeze(flora),
    caps: deepFreeze(VOLCANO_TERRACE_CAPS.map((c) => capRec(c.x, c.y, c.z, c.sx, c.sz, c.id, c.tier))),
    segments: deepFreeze(segments),
    notch: Object.freeze({ az: NOTCH_AZ, halfWidth: rim.halfWidth, treatment: { SPRING_RUNOFF: "gully", SUMMER_PRESSURE: "split", AUTUMN_OVERFLOW: "widened", WINTER_CRUST: "crust" }[named] }),
    gap: Object.freeze({ x: GAP.x, z: GAP.z, r: GAP.r }),
    silhouette: Object.freeze({
      rim: Object.freeze(rimSignature({ hexes, stones })),
      coast: Object.freeze(coastSignature({ stones, foams })),
    }),
  });
  POSE_CACHE.set(named, pose);
  return pose;
}