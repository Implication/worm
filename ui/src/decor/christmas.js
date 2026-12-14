// ui/src/decor/christmas.js
//
// Issue #250 (M1 of epic #247): Lofi Alpine Christmas Market & Steam-Train
// Village — the still composition.
//
// Read the way the default camera sees it (north = -z, near edge = +z):
//   north  four timber chalets, the decorated great fir, the lantern walk
//   east   three striped-awning market stalls against the chalet row
//   south  frozen skating pond, snowman, drifts
//   s-e    station platform + steam-train track bed (an L into the east edge)
//   ring   dense snowy conifer slopes, then a far ridge silhouette
//
// M1 is composition only: motion/rig is M2, the sandbox kit is M3, audio is
// M4. The whole village renders as three InstancedMesh batches (structure,
// glow, ice) so the detail costs three draw calls instead of one per box —
// ui/test/christmas-market.test.mjs locks the art contract and that budget.

// Snow surface. Ground tiles are centred at y=-0.25 with height 0.5, so the
// playfield surface the village is built on sits at y=0.
const G = 0;

// Great-fir cap: the plain template tips out at 3.52 (snow cap on the last
// tier) and the star sits on that tip. The fir anchor's `h`/`starY` read
// these, so the geometry and the M2/M3 contract cannot drift apart.
const FIR_TIP = 3.52;
const FIR_STAR_BASE = FIR_TIP - 0.02;
const FIR_STAR_TOP = FIR_STAR_BASE + 0.5;

// Palette: deep evergreen night, hearth amber, mulled-wine crimson, soft cream
// snow, frosted spruce, timber cedar, warm key light.
const SNOW = "#f1f5f9";        // soft cream snow
const SNOW_D = "#cbd8e3";      // shaded snow / drift undersides
const SPRUCE = "#166534";      // frosted spruce (mid)
const SPRUCE_D = "#0f3d24";    // deep spruce (lower tiers)
const SPRUCE_L = "#1f7a44";    // lit spruce (upper tiers)
const PINE_FAR = "#12301f";    // conifer slope, mid distance
const PINE_FART = "#0c2217";   // ridge silhouette
const TIMBER = "#6b442a";      // timber cedar
const TIMBER_D = "#4a2f1d";
const TIMBER_L = "#8a5a37";
const PLASTER = "#e6d8c2";     // chalet walls
const STONE = "#4a5560";
const STONE_D = "#39434c";
const AMBER = "#fbbf24";       // hearth amber
const GOLD = "#fcd34d";
const CRIMSON = "#dc2626";     // mulled-wine crimson
const PINE_GREEN = "#22c55e";  // gift wrap / garland accent
const CREAM = "#f8fafc";
const ICE = "#cfe3f2";
const ICE_D = "#a9c6de";

// Batch kinds: "s" structure (lit), "g" glow (unlit, tone-mapped off),
// "i" ice (glossy). Anything else is a bug, and build() asserts on it.
function B(x, y, z, sx, sy, sz, c, k) {
  return { x, y, z, sx, sy, sz, c, k: k || "s" };
}

// ---- Prop templates ------------------------------------------------------
// Each prop is authored facing +z with its base at y=0, then placed with a
// position, a quarter-turn rotation and a uniform scale. Authoring once and
// placing many is what keeps the village cheap.

const PROPS = {
  // Snow-laden conifer, ~3.6 units tall at s=1.
  fir: [
    B(0, G, 0, 0.34, 0.9, 0.34, TIMBER_D),
    B(0, G + 0.55, 0, 2.1, 0.95, 2.1, SPRUCE_D),
    B(0, G + 1.45, 0, 1.6, 0.85, 1.6, SPRUCE),
    B(0, G + 2.2, 0, 1.15, 0.75, 1.15, SPRUCE_L),
    B(0, G + 2.9, 0, 0.55, 0.62, 0.55, SPRUCE),
    B(0, G + 1.5, 0, 1.72, 0.15, 1.72, SNOW),
    B(0, G + 2.25, 0, 1.24, 0.14, 1.24, SNOW),
    B(0, G + 2.95, 0, 0.44, 0.16, 0.44, SNOW),
  ],

  // Ridge / far-slope conifer: flat colour, no snow caps, no trunk.
  firFar: [
    B(0, G, 0, 1.7, 1.0, 1.7, PINE_FART),
    B(0, G + 0.9, 0, 1.25, 1.0, 1.25, PINE_FAR),
    B(0, G + 1.8, 0, 0.8, 0.9, 0.8, PINE_FAR),
    B(0, G + 2.6, 0, 0.4, 0.7, 0.4, PINE_FAR),
  ],

  // Ishidoro-style iron street lantern: post, hood, glowing core, snow cap.
  lantern: [
    B(0, G, 0, 0.5, 0.22, 0.5, STONE_D),
    B(0, G + 0.15, 0, 0.2, 2.25, 0.2, TIMBER_D),
    B(0, G + 2.3, 0, 0.5, 0.14, 0.5, TIMBER),
    B(0, G + 2.42, 0, 0.62, 0.14, 0.62, SNOW),
    B(0, G + 1.85, 0, 0.38, 0.46, 0.38, AMBER, "g"),
  ],

  // Timber chalet, ~5 units tall, front (door + lit windows) facing +z.
  chalet: [
    B(0, G - 0.05, 0, 4.7, 0.5, 4.1, STONE_D),                    // foundation
    B(0, G + 0.4, 0, 4.4, 2.2, 3.8, PLASTER),                     // walls
    B(-2.05, G + 0.4, -1.75, 0.32, 2.3, 0.32, TIMBER),            // corner posts
    B(2.05, G + 0.4, -1.75, 0.32, 2.3, 0.32, TIMBER),
    B(-2.05, G + 0.4, 1.75, 0.32, 2.3, 0.32, TIMBER),
    B(2.05, G + 0.4, 1.75, 0.32, 2.3, 0.32, TIMBER),
    B(0, G + 2.55, 0, 4.9, 0.22, 4.3, TIMBER_L),                  // eave beam
    B(0, G + 2.75, 0, 5.5, 0.5, 4.9, TIMBER_D),                   // roof, low tier
    B(0, G + 3.22, 0, 5.2, 0.16, 4.6, SNOW),
    B(0, G + 3.34, 0, 4.7, 0.52, 3.2, TIMBER_D),                  // roof, mid tier
    B(0, G + 3.82, 0, 4.4, 0.16, 2.95, SNOW),
    B(0, G + 3.94, 0, 2.5, 0.5, 1.6, TIMBER_D),                   // roof, crest
    B(0, G + 4.4, 0, 2.3, 0.18, 1.4, SNOW),
    B(-1.3, G + 3.3, -0.7, 0.55, 1.7, 0.55, STONE),               // chimney
    B(-1.3, G + 4.95, -0.7, 0.72, 0.18, 0.72, SNOW),
    B(-1.05, G + 1.05, 1.9, 0.78, 0.82, 0.14, TIMBER),            // window frames
    B(1.05, G + 1.05, 1.9, 0.78, 0.82, 0.14, TIMBER),
    B(-1.05, G + 1.15, 1.98, 0.56, 0.62, 0.1, AMBER, "g"),        // hearth light
    B(1.05, G + 1.15, 1.98, 0.56, 0.62, 0.1, AMBER, "g"),
    B(0, G + 0.42, 1.9, 0.9, 1.4, 0.14, CRIMSON),                 // door
    B(0, G + 0.3, 2.25, 1.1, 0.14, 0.6, SNOW),                    // doorstep
    B(0, G + 1.95, 1.94, 1.5, 0.12, 0.34, SNOW),                  // sill snow over door
  ],

  // Market stall, ~2.6 units tall, counter and awning facing +z. The awning is
  // six stripes per row in alternating cream/crimson, two rows deep.
  stall: [
    B(0, G, -1.25, 0.22, 2.1, 0.22, TIMBER),                      // corner posts
    B(0, G, 1.25, 0.22, 2.1, 0.22, TIMBER),
    B(-1.15, G, -1.25, 0.22, 2.1, 0.22, TIMBER),
    B(-1.15, G, 1.25, 0.22, 2.1, 0.22, TIMBER),
    B(-1.2, G + 0.5, 0, 0.18, 1.6, 2.7, TIMBER_D),                // back board
    B(-0.55, G + 0.95, 0, 1.0, 0.3, 2.7, TIMBER),                 // counter body
    B(-0.5, G + 1.22, 0, 1.15, 0.12, 2.85, TIMBER_L),             // counter top
    B(-0.5, G + 1.34, -0.95, 0.62, 0.34, 0.5, CRIMSON),           // goods on counter
    B(-0.5, G + 1.34, -0.32, 0.62, 0.34, 0.5, GOLD),
    B(-0.5, G + 1.34, 0.32, 0.62, 0.34, 0.5, SPRUCE_L),
    B(-0.5, G + 1.34, 0.95, 0.62, 0.34, 0.5, CREAM),
    B(0.55, G, 1.55, 0.7, 0.55, 0.7, TIMBER),                     // crate out front
    ...awning(),
  ],
};

// Awning geometry: two rows of six stripes, sloping out from the roofline.
function awning() {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const zz = -1.45 + i * 0.58;
    const c = i % 2 ? CREAM : CRIMSON;
    out.push(B(-1.55, G + 2.05, zz, 1.0, 0.14, 0.55, c));
    out.push(B(-0.65, G + 2.35, zz, 1.0, 0.14, 0.55, c));
    out.push(B(-0.65, G + 2.48, zz, 0.86, 0.12, 0.4, SNOW));
  }
  return out;
}

// The decorated great fir: the same tree plus warm golden lights and a star
// cap. Its own template rather than a scale test on `fir`, so the slope firs
// stay bare and cheap and the ornament count is explicit. The glow boxes here
// are what the `star`/lights anchor flags point at, and what M2's twinkle rig
// and M3's kit hang off.
function firLights() {
  // Baubles set into the three visible foliage tiers, evenly spaced and
  // angularly staggered so the pattern reads as a garland, not noise.
  const tiers = [
    { y: 1.05, r: 0.98, n: 8 },   // lower tier, half-width 1.05
    { y: 1.95, r: 0.74, n: 6 },   // mid tier, half-width 0.8
    { y: 2.62, r: 0.53, n: 5 },   // upper tier, half-width 0.575
  ];
  const out = [];
  tiers.forEach((t, ti) => {
    for (let i = 0; i < t.n; i++) {
      const a = (i / t.n) * Math.PI * 2 + ti * 0.4;
      const c = i % 2 ? GOLD : AMBER;
      out.push(B(Math.cos(a) * t.r, G + t.y - 0.09, Math.sin(a) * t.r, 0.18, 0.18, 0.18, c, "g"));
    }
  });
  return out;
}

// Star cap: a bright cube crossed by two bars so it reads as a star rather
// than one more ornament even at distance.
function firStar() {
  return [
    B(0, G + FIR_STAR_BASE, 0, 0.5, 0.5, 0.5, GOLD, "g"),
    B(0, G + FIR_STAR_BASE + 0.17, 0, 0.92, 0.16, 0.16, GOLD, "g"),
    B(0, G + FIR_STAR_BASE + 0.17, 0, 0.16, 0.16, 0.92, GOLD, "g"),
  ];
}

// Small props, merged into PROPS so the table above stays readable.
const FIR_LIGHTS = firLights();
const FIR_STAR = firStar();
Object.assign(PROPS, {
  firGreat: [...PROPS.fir, ...FIR_LIGHTS, ...FIR_STAR],
  // Wrapped present, ~0.75 units tall: box, lid, two ribbon runs.
  giftRed: gift(CRIMSON, GOLD),
  giftGreen: gift(PINE_GREEN, CREAM),
  giftGold: gift(GOLD, CRIMSON),

  // Three-ball snowman with a carrot nose and a crimson scarf.
  snowman: [
    B(0, G, 0, 1.15, 0.95, 1.15, SNOW),
    B(0, G + 0.85, 0, 0.85, 0.75, 0.85, SNOW),
    B(0, G + 1.5, 0, 0.6, 0.58, 0.6, SNOW),
    B(0, G + 1.42, 0, 0.72, 0.16, 0.72, CRIMSON),                 // scarf collar
    B(0.18, G + 1.52, 0.28, 0.3, 0.12, 0.22, CRIMSON),            // scarf tail
    B(0, G + 1.68, 0.3, 0.22, 0.14, 0.26, "#fb923c"),             // nose
    B(-0.13, G + 1.78, 0.28, 0.1, 0.1, 0.1, "#0f172a"),           // eyes
    B(0.13, G + 1.78, 0.28, 0.1, 0.1, 0.1, "#0f172a"),
    B(-0.5, G + 0.95, 0, 0.5, 0.1, 0.1, TIMBER_D),                // arms
    B(0.5, G + 1.05, 0, 0.5, 0.1, 0.1, TIMBER_D),
    B(0, G + 1.98, 0, 0.5, 0.14, 0.5, SNOW),                      // hat brim
    B(0, G + 2.08, 0, 0.34, 0.3, 0.34, CRIMSON),                  // hat crown
  ],

  // Snow-covered park bench, seat facing +z.
  bench: [
    B(0, G + 0.28, 0, 2.2, 0.14, 0.62, TIMBER_L),
    B(0, G + 0.62, -0.28, 2.2, 0.5, 0.14, TIMBER),
    B(-0.85, G, 0, 0.16, 0.3, 0.55, TIMBER_D),
    B(0.85, G, 0, 0.16, 0.3, 0.55, TIMBER_D),
    B(0, G + 0.42, 0, 2.05, 0.1, 0.5, SNOW),
  ],

  // Track sleeper (spans across a run heading +z; rotate for the cross run).
  sleeper: [B(0, G + 0.14, 0, 2.3, 0.12, 0.36, TIMBER_D)],

  // Low snow drift, used to soften foundations and bank the pond.
  drift: [B(0, G, 0, 2.4, 0.22, 1.6, SNOW)],
});

function gift(body, ribbon) {
  return [
    B(0, G, 0, 0.8, 0.62, 0.8, body),
    B(0, G + 0.58, 0, 0.9, 0.16, 0.9, body),
    B(0, G + 0.05, 0, 0.94, 0.5, 0.18, ribbon),
    B(0, G + 0.05, 0, 0.18, 0.5, 0.94, ribbon),
    B(0, G + 0.72, 0, 0.94, 0.12, 0.2, SNOW),
  ];
}

// Station contract: the numbers M2's train rig berths against. Named once and
// read by both the template below and the anchors, so the platform edge the
// train lines up with is the edge that is actually drawn.
const STATION = {
  deckY: 0.5,      // platform deck top — the train floor lines up here
  canopyY: 2.5,    // canopy underside, the door-clearance height
  signY: 2.62,     // top of the lit sign face
  signZ: -2.05,    // sign face, on the track side of the platform
  berthZ: -2.1,    // platform edge nearest the track bed (half the 4.2 deck)
};

// Station: platform, canopy, lit sign board, a crate left on the platform.
// Authored with the platform edge facing -z (toward the track).
PROPS.station = [
  B(0, G, 0, 3.6, STATION.deckY, 4.2, STONE),
  B(0, G + 0.5, -2.15, 3.6, 0.14, 0.24, SNOW),
  B(-1.2, G + 0.5, 0.6, 0.18, 2.0, 0.18, TIMBER),
  B(1.2, G + 0.5, 0.6, 0.18, 2.0, 0.18, TIMBER),
  B(-1.2, G + 0.5, -1.4, 0.18, 2.0, 0.18, TIMBER),
  B(1.2, G + 0.5, -1.4, 0.18, 2.0, 0.18, TIMBER),
  B(0, G + STATION.canopyY, -0.4, 4.2, 0.34, 3.6, TIMBER_D),
  B(0, G + 2.82, -0.4, 3.9, 0.16, 3.3, SNOW),
  B(0, G + 2.2, -1.95, 2.6, 0.5, 0.16, CRIMSON),
  B(0, G + 2.28, STATION.signZ, 2.2, 0.34, 0.08, GOLD, "g"),
  B(0, G + 0.62, 1.2, 1.6, 0.12, 0.5, TIMBER_L),
  B(-1.35, G + 0.5, -1.0, 0.9, 0.9, 0.9, TIMBER),
  B(-1.35, G + 1.35, -1.0, 0.7, 0.14, 0.7, SNOW),
];

// ---- Placement plan ----------------------------------------------------
/**
 * A placed prop: [name, x, z, rotation(deg), scale].
 * @typedef {[string, number, number, number, number]} XmasPlacement
 */
// [prop, x, z, rotation(deg), scale]. North is -z. This single table is the
// composition: chalets and the great fir across the north, stalls down the
// east side, pond and snowman along the south, station and track bed in the
// south-east corner, conifer slopes and a far ridge closing the ring.
/** @type {XmasPlacement[]} */
const PLAN = [
  // north: chalet row (fronts face the square) + the decorated great fir
  ["chalet", -13.6, -13.0, 0, 1.0],
  ["chalet", -7.2, -14.8, 0, 0.9],
  ["chalet", 7.2, -14.8, 0, 0.9],
  ["chalet", 13.6, -13.0, 0, 1.0],
  ["firGreat", 0, -12.4, 0, 2.3],
  ["fir", -4.0, -11.6, 0, 1.1],
  ["fir", 4.0, -11.6, 0, 1.1],
  ["fir", -10.6, -10.4, 0, 1.25],
  ["fir", 10.6, -10.4, 0, 1.25],
  ["fir", -17.4, -10.6, 0, 1.5],
  ["fir", 17.4, -11.0, 0, 1.5],

  // lantern walk along the north edge of the square
  ["lantern", -11.4, -9.6, 0, 1],
  ["lantern", -3.4, -9.2, 0, 1],
  ["lantern", 3.4, -9.2, 0, 1],
  ["lantern", 11.4, -9.6, 0, 1],
  ["lantern", 11.5, -2.9, -90, 1],
  ["lantern", 11.5, 2.5, -90, 1],

  // east: market stalls, fronts turned west into the square
  ["stall", 12.8, -5.6, -90, 1],
  ["stall", 12.8, -0.2, -90, 1],
  ["stall", 12.8, 5.2, -90, 1],

  // gifts heaped around the great fir, plus a few by the stalls and station
  ["giftRed", -2.6, -10.6, 12, 1.1],
  ["giftGreen", 2.4, -10.8, -20, 1.0],
  ["giftGold", -1.4, -9.9, 40, 0.85],
  ["giftRed", 1.5, -9.6, -8, 0.8],
  ["giftGreen", 0.1, -10.3, 65, 1.25],
  ["giftGold", 11.2, -7.6, 25, 0.9],
  ["giftRed", 11.2, 6.8, -35, 1.0],
  ["giftGreen", 9.9, 12.4, 15, 0.9],

  // south: skating pond, snowman, benches on the near bank
  ["snowman", -9.8, 10.2, 20, 1],
  ["bench", -6.4, 15.4, 180, 1],
  ["bench", -2.8, 15.4, 180, 1],
  ["bench", 10.2, 13.6, 180, 0.9],

  // s-e: the station, platform edge facing the track bed
  ["station", 11.4, 13.2, 0, 1],

  // west + south conifer slopes
  ["fir", -14.2, -6.4, 0, 1.6],
  ["fir", -16.4, -2.4, 0, 1.8],
  ["fir", -14.8, 1.6, 0, 1.5],
  ["fir", -17.2, 5.4, 0, 1.7],
  ["fir", -13.2, 6.6, 0, 1.2],
  ["fir", -19.0, -8.4, 0, 1.9],
  ["fir", -18.4, 9.2, 0, 1.6],
  ["fir", -15.6, 11.4, 0, 1.4],
  ["fir", -12.4, 14.2, 0, 1.3],
  ["fir", 2.6, 15.2, 0, 1.25],
  ["fir", 6.4, 14.6, 0, 1.1],
  ["fir", 16.2, 13.4, 0, 1.35],
];

// ---- Absolute ground work ----------------------------------------------
// The apron, the track bed and the pond are not props: they are the ground the
// village sits on, so they are authored in world space rather than placed.

const BOARD_X = 10.5, BOARD_Z = 7.5;   // playfield half-extents (22x16 cells)
const APRON_STEP = 5, APRON_REACH = 22.5;

// Snow apron: chunky slabs out to the fog line, skipping the board itself.
function apronBoxes() {
  const out = [];
  for (let x = -20; x <= 20; x += APRON_STEP) {
    for (let z = -20; z <= 20; z += APRON_STEP) {
      if (Math.abs(x) <= BOARD_X && Math.abs(z) <= BOARD_Z) continue;
      if (Math.hypot(x, z) > APRON_REACH) continue;
      out.push(B(x, G - 1.2, z, 5.6, 1.2, 5.6, SNOW_D));
    }
  }
  return out;
}

// Steam-train track bed: an L from the far north down the east edge, then west
// to a buffer stop beside the station.
const TRACK = {
  v: { x: 16.6, z0: -15.2, z1: 9.6 },
  h: { z: 9.6, x0: 12.6, x1: 16.6 },
};

function trackBoxes() {
  const out = [];
  const v = TRACK.v, vz = (v.z0 + v.z1) / 2, vlen = v.z1 - v.z0;
  out.push(B(v.x, G, vz, 2.8, 0.18, vlen, STONE_D));
  out.push(B(v.x - 0.55, G + 0.18, vz, 0.16, 0.14, vlen - 0.2, STONE));
  out.push(B(v.x + 0.55, G + 0.18, vz, 0.16, 0.14, vlen - 0.2, STONE));
  const h = TRACK.h, hx = (h.x0 + h.x1) / 2, hlen = h.x1 - h.x0;
  out.push(B(hx, G, h.z, hlen + 0.4, 0.18, 2.8, STONE_D));
  out.push(B(hx, G + 0.18, h.z - 0.55, hlen - 0.2, 0.14, 0.16, STONE));
  out.push(B(hx, G + 0.18, h.z + 0.55, hlen - 0.2, 0.14, 0.16, STONE));
  out.push(B(h.x0, G, h.z, 0.5, 0.9, 1.8, TIMBER_D));            // buffer stop
  out.push(B(h.x0, G + 0.9, h.z, 0.62, 0.14, 1.9, SNOW));
  return out;
}

/** @returns {XmasPlacement[]} */
function sleeperPlacements() {
  const out = [];
  for (let z = TRACK.v.z0 + 0.4; z < TRACK.v.z1; z += 0.85) out.push(["sleeper", TRACK.v.x, z, 0, 1]);
  for (let x = TRACK.h.x0 + 0.4; x < TRACK.h.x1; x += 0.85) out.push(["sleeper", x, TRACK.h.z, 90, 1]);
  return out;
}

// Frozen skating pond: a shaded basin, the ice sheet just below its lip, and
// two pale streaks of shine across the surface.
const POND = { x: -4.6, z: 12.8, w: 6.8, d: 3.6 };

function pondBoxes() {
  return [
    B(POND.x, G - 0.05, POND.z, POND.w, 0.3, POND.d, STONE_D),
    B(POND.x, G + 0.02, POND.z, POND.w - 0.5, 0.22, POND.d - 0.55, ICE, "i"),
    B(POND.x - 1.0, G + 0.245, POND.z - 0.4, 1.6, 0.02, 0.5, "#eaf5ff", "i"),
    B(POND.x + 1.4, G + 0.245, POND.z + 0.5, 1.1, 0.02, 0.34, "#eaf5ff", "i"),
  ];
}

// Far ridge silhouette closing the ring behind the slopes: [x, z, scale].
/** @type {[number, number, number][]} */
const RIDGE = [
  [-19.6, -14.0, 1.1], [-15.0, -17.4, 1.3], [-8.4, -18.2, 1.0], [-1.6, -18.8, 1.2],
  [5.2, -18.4, 1.05], [11.8, -17.6, 1.25], [17.6, -15.6, 1.15], [20.4, -9.4, 1.0],
  [21.0, -2.0, 1.2], [-21.0, -3.6, 1.1], [-20.6, 3.2, 1.3], [19.6, 6.6, 1.05],
];

// ---- Art contract ------------------------------------------------------
// Frozen summary of the composition so tests (and M2/M3) can reason about the
// village without re-reading the tables.

/** @returns {XmasPlacement[]} */
function allPlacements() {
  return PLAN.concat(
    sleeperPlacements(),
    RIDGE.map(([x, z, s]) => /** @type {XmasPlacement} */(["firFar", x, z, 0, s])),
  );
}

function countPlan() {
  const c = {};
  for (const [name] of allPlacements()) c[name] = (c[name] || 0) + 1;
  return c;
}

// World position of a prop-local (dx, dz) under the same yaw transform
// `emit` uses, so anchor bearings stay correct if the plan ever rotates a
// prop. Returns absolute world x/z, not the raw offset.
function place(px, pz, dx, dz, deg) {
  const ry = (deg * Math.PI) / 180, cos = Math.cos(ry), sin = Math.sin(ry);
  return [px + dx * cos + dz * sin, pz - dx * sin + dz * cos];
}

// The station entry is part of the art contract: M2's train rig derives its
// berth from it, so a plan that lost the station must fail loudly, not
// silently hand M2 a zero-length seam.
const STATION_PLAN = PLAN.find(([n]) => n === "station");
if (!STATION_PLAN) throw new Error("christmas: PLAN must place the station (M2 berths on it)");

function stationArt() {
  const [, sx, sz, deg, s] = STATION_PLAN;
  const [berthX, berthZ] = place(sx, sz, 0, STATION.berthZ * s, deg);
  const [signX, signZ] = place(sx, sz, 0, STATION.signZ * s, deg);
  return Object.freeze({
    x: sx, z: sz, deg, scale: s,
    deckY: G + STATION.deckY * s,
    canopyY: G + STATION.canopyY * s,
    signX, signY: G + STATION.signY * s, signZ,
    berthX, berthZ,
  });
}

// The decorated great fir is contract art too: M2's twinkle rig and M3's kit
// need its position and star height without re-reading the PLAN table.
const GREAT_FIR_PLAN = PLAN.find(([n]) => n === "firGreat");
if (!GREAT_FIR_PLAN) throw new Error("christmas: PLAN must place the decorated great fir");

function greatFirArt() {
  const [, x, z, deg, s] = GREAT_FIR_PLAN;
  return Object.freeze({
    x, z, deg, scale: s,
    height: FIR_STAR_TOP * s, tip: FIR_TIP * s,
    starY: G + (FIR_STAR_BASE + 0.25) * s,
    lights: FIR_LIGHTS.length, star: FIR_STAR.length,
  });
}

export const XMAS_ART = Object.freeze({
  ground: G,
  reach: APRON_REACH,
  pond: Object.freeze({ ...POND }),
  track: Object.freeze({ v: Object.freeze({ ...TRACK.v }), h: Object.freeze({ ...TRACK.h }) }),
  station: stationArt(),
  fir: greatFirArt(),
  props: Object.freeze(Object.keys(PROPS).sort()),
  counts: Object.freeze(countPlan()),
});

// Live render state: rebuilt whenever the theme is (re)built. `batches` is the
// draw-call budget — three, ever: structure, glow, ice.
export const christmasMarket = {
  built: false,
  instances: 0,
  batches: [],
  meshes: [],
  art: XMAS_ART,
};

// ---- Builder -----------------------------------------------------------
export function build(ctx) {
  const { THREE, box, dummy, decorGroup, decorMats, tmpColor } = ctx;

  // Rebuild-safe: drop the previous village before laying the new one down.
  for (const m of christmasMarket.meshes) m.dispose();
  christmasMarket.meshes.length = 0;
  christmasMarket.batches.length = 0;

  const std = [], glow = [], ice = [];

  // Place a template box through a (scale, yaw, translate) transform.
  const emit = (rel, px, pz, ry, s) => {
    const rx = rel.x * s, rz = rel.z * s;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const out = {
      x: px + rx * cos + rz * sin,
      y: rel.y * s,
      z: pz - rx * sin + rz * cos,
      sx: rel.sx * s, sy: rel.sy * s, sz: rel.sz * s,
      c: rel.c, ry,
    };
    if (rel.k === "g") glow.push(out);
    else if (rel.k === "i") ice.push(out);
    else if (rel.k === "s") std.push(out);
    else throw new Error("christmas: unknown batch kind '" + rel.k + "'");
  };

  for (const b of apronBoxes()) emit(b, 0, 0, 0, 1);
  for (const b of trackBoxes()) emit(b, 0, 0, 0, 1);
  for (const b of pondBoxes()) emit(b, 0, 0, 0, 1);
  for (const [name, x, z, deg, s] of allPlacements()) {
    const tmpl = PROPS[name];
    if (!tmpl) throw new Error("christmas: unknown prop '" + name + "'");
    const ry = (deg * Math.PI) / 180;
    for (const rel of tmpl) emit(rel, x, z, ry, s);
  }

  const addBatch = (list, name, material) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(box, material, list.length);
    mesh.frustumCulled = false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      dummy.position.set(b.x, b.y + b.sy / 2, b.z);
      dummy.rotation.set(0, b.ry, 0);
      dummy.scale.set(b.sx, b.sy, b.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tmpColor.set(b.c));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.name = name;
    decorGroup.add(mesh);
    decorMats.push(material);   // so the theme's decorFog contract reaches it
    christmasMarket.meshes.push(mesh);
    christmasMarket.batches.push(name);
  };

  addBatch(std, "xmas-structure",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.02, fog: false }));
  addBatch(glow, "xmas-glow",
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
  addBatch(ice, "xmas-ice",
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.12, metalness: 0.08, fog: false }));

  christmasMarket.instances = std.length + glow.length + ice.length;
  christmasMarket.built = true;
  writeAnchors(ctx);
}

// ---- Anchors -----------------------------------------------------------
// Typed, stable world-space hooks for M2 (motion/rig) and M3 (sandbox kit):
// where the pond ice is, where the train runs, where a lantern flame or a
// chalet chimney lives. Slot arrays are preallocated by the renderer; `.n` is
// the live count, so a rebuild never allocates.
function writeAnchors(ctx) {
  const a = ctx.christmasAnchors;
  if (!a) return;
  const put = (list, rec) => {
    if (list.n < list.length) Object.assign(list[list.n++], rec);
  };
  const phase = (x, z) => (x * 0.7 + z * 1.3) % 6.28319;

  put(a.ponds, {
    x: POND.x, z: POND.z, gy: G + 0.24,
    w: POND.w - 0.5, d: POND.d - 0.55,
  });

  put(a.tracks, {
    x: TRACK.v.x, z: (TRACK.v.z0 + TRACK.v.z1) / 2, gy: G + 0.32,
    axis: 1, from: TRACK.v.z0, to: TRACK.v.z1,
  });
  put(a.tracks, {
    x: (TRACK.h.x0 + TRACK.h.x1) / 2, z: TRACK.h.z, gy: G + 0.32,
    axis: 0, from: TRACK.h.x0, to: TRACK.h.x1,
  });

  for (const [name, x, z, deg, s] of PLAN) {
    if (name === "firGreat") {
      // The decorated tree: `star`/`lights` are counts of real glow geometry,
      // not flags hoping something gets drawn. M2's twinkle rig and M3's kit
      // address the star by starY, the garland by the tier lights.
      put(a.firs, {
        x, z, gy: G, h: FIR_STAR_TOP * s, crownY: G + 3.1 * s,
        star: 1, starY: G + (FIR_STAR_BASE + 0.25) * s, lights: FIR_LIGHTS.length,
      });
    } else if (name === "lantern") {
      put(a.lanterns, {
        x, z, gy: G, capY: G + 2.56 * s, flameY: G + 2.08 * s, phase: phase(x, z),
      });
    } else if (name === "stall") {
      put(a.stalls, {
        x, z, gy: G + 1.34 * s, facing: deg, awningY: G + 2.6 * s, phase: phase(z, x),
      });
    } else if (name === "chalet") {
      put(a.chalets, {
        x, z, gy: G, doorZ: z + 1.97 * s, roofY: G + 4.58 * s,
        chimneyX: x - 1.3 * s, chimneyY: G + 5.13 * s,
      });
    } else if (name === "snowman") {
      put(a.snowmen, { x, z, gy: G, h: 2.42 * s, headY: G + 1.79 * s });
    } else if (name === "station") {
      // M2's train rig: berthX/berthZ is the platform edge the train pulls up
      // against, deckY the floor height it levels to, canopyY the clearance it
      // stops under. signX/signZ is where the lit board faces the platform.
      const [signX, signZ] = place(x, z, 0, STATION.signZ * s, deg);
      const [berthX, berthZ] = place(x, z, 0, STATION.berthZ * s, deg);
      put(a.station, {
        x, z, gy: G,
        deckY: G + STATION.deckY * s,
        canopyY: G + STATION.canopyY * s,
        signX, signY: G + STATION.signY * s, signZ,
        berthX, berthZ, facing: deg,
      });
    }
  }
}
