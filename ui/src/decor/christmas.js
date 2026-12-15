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

/**
 * A placed prop: [name, x, z, rotation(deg), scale, lift?]. `lift` raises the
 * prop off the apron (pond ice, the railway berm, terraces).
 * @typedef {[string, number, number, number, number, number?]} XmasPlacement
 */

// ---- Steam train -------------------------------------------------------
// The village's namesake: a toy voxel locomotive, tender and lit passenger
// carriages standing on the ridge track bed just short of the switch, as if
// just arrived. Authored facing +z; placed along the run.
const TRAIN_DARK = "#2b2f38";
const TRAIN_IRON = "#3d434f";
const TRAIN_CAB = "#7a2f38";
const TRAIN_SHADE = "#171a20";

function wheels(zs, r, xOff) {
  const out = [];
  for (const z of zs) {
    for (const x of [-xOff, xOff]) {
      out.push(B(x, G + r - 0.45, z, 0.88, 0.9, 0.32, TRAIN_SHADE));
      out.push(B(x, G + r - 0.2, z, 0.5, 0.42, 0.36, TRAIN_IRON));
    }
  }
  return out;
}

function carriageWindows() {
  const out = [];
  for (let i = 0; i < 4; i++) {
    const z = -1.62 + i * 1.08;
    out.push(B(-0.92, G + 1.05, z, 0.1, 0.64, 0.64, AMBER, "g"));
    out.push(B(0.92, G + 1.05, z, 0.1, 0.64, 0.64, AMBER, "g"));
  }
  return out;
}

PROPS.locomotive = [
  B(0, G + 0.18, 0, 1.9, 0.32, 5.0, TRAIN_DARK),                    // frame
  B(0, G + 0.2, 2.62, 1.75, 0.5, 0.55, "#9a6237"),                  // cowcatcher
  B(0, G + 0.52, 2.45, 1.35, 0.34, 0.3, "#9a6237"),
  B(0, G + 0.5, 0.75, 1.35, 1.25, 3.4, TRAIN_IRON),                  // boiler
  B(0, G + 0.58, 2.4, 1.15, 1.1, 0.3, "#c3c9d4"),                    // smokebox door
  B(0, G + 1.72, 0.75, 1.46, 0.12, 3.3, SNOW),                       // snow on boiler
  B(0, G + 1.75, 1.95, 0.62, 0.85, 0.62, TRAIN_SHADE),               // funnel
  B(0, G + 2.55, 1.95, 0.82, 0.22, 0.82, "#0f1218"),
  B(0, G + 1.75, 0.25, 0.56, 0.46, 0.56, TRAIN_IRON),                // steam dome
  B(0, G + 1.75, -0.45, 0.5, 0.4, 0.5, TRAIN_IRON),                  // sandbox
  B(0, G + 0.5, -1.6, 1.8, 1.62, 1.75, TRAIN_CAB),                   // cab
  B(0, G + 1.18, -1.02, 1.5, 0.78, 0.12, AMBER, "g"),                // cab window
  B(0, G + 2.1, -1.6, 2.02, 0.16, 1.95, TIMBER_D),                   // cab roof
  B(0, G + 2.22, -1.6, 1.92, 0.14, 1.85, SNOW),
  B(0, G + 1.62, 2.32, 0.44, 0.44, 0.3, GOLD, "g"),                  // headlamp
  B(0, G + 2.02, 2.32, 0.52, 0.14, 0.42, SNOW),
  ...wheels([0.95, -0.05, -1.05], 0.85, 0.86),
  ...wheels([2.15], 0.6, 0.86),
];

PROPS.tender = [
  B(0, G + 0.18, 0, 1.9, 0.3, 3.5, TRAIN_DARK),
  B(0, G + 0.48, 0, 1.72, 1.12, 3.3, TRAIN_IRON),
  B(0, G + 1.58, 0, 1.5, 0.5, 2.7, "#23262e"),                       // coal load
  B(0, G + 1.62, 0.45, 1.15, 0.3, 1.15, "#14171c"),
  B(0, G + 1.64, -0.6, 0.95, 0.26, 0.95, "#14171c"),
  B(0, G + 1.7, 0, 1.6, 0.12, 3.05, SNOW),
  ...wheels([1.0, -1.0], 0.7, 0.86),
];

PROPS.carriage = [
  B(0, G + 0.18, 0, 1.9, 0.28, 4.6, TRAIN_DARK),
  B(0, G + 0.46, 0, 1.8, 1.5, 4.4, "#6d2f3a"),
  B(0, G + 0.52, 0, 1.86, 0.1, 4.45, GOLD),                           // trim
  B(0, G + 1.96, 0, 2.0, 0.18, 4.6, TIMBER_D),
  B(0, G + 2.1, 0, 1.9, 0.14, 4.4, SNOW),
  ...carriageWindows(),
  ...wheels([1.45, -1.45], 0.68, 0.86),
];

// ---- Gingerbread folk --------------------------------------------------
// The village's people are gingerbread men: baked-cedar bodies with royal-icing
// faces and buttons, arms held out in the classic pose. Small and toy-like so
// they read against the chalets without competing with them.
const GINGER = "#a9662f";
const GINGER_D = "#8a4f24";
const ICING = "#fdf7ec";

/**
 * @param {string} accent bow / button colour
 * @param {string|null} hat top-of-head accessory colour (null = bare head)
 * @param {boolean} skating blades + a forward lean
 */
function gingerbread(accent, hat, skating) {
  const p = [];
  // legs
  p.push(B(-0.12, G + 0.0, 0, 0.15, 0.34, 0.17, GINGER_D));
  p.push(B(0.12, G + 0.0, 0, 0.15, 0.34, 0.17, GINGER_D));
  // torso
  p.push(B(0, G + 0.32, 0, 0.36, 0.42, 0.19, GINGER));
  // icing hem
  p.push(B(0, G + 0.32, 0, 0.38, 0.05, 0.21, ICING));
  // arms, held out
  p.push(B(-0.3, G + 0.5, 0, 0.26, 0.15, 0.16, GINGER));
  p.push(B(0.3, G + 0.5, 0, 0.26, 0.15, 0.16, GINGER));
  // icing cuffs
  p.push(B(-0.43, G + 0.5, 0, 0.06, 0.17, 0.18, ICING));
  p.push(B(0.43, G + 0.5, 0, 0.06, 0.17, 0.18, ICING));
  // head + icing face
  p.push(B(0, G + 0.75, 0, 0.32, 0.3, 0.22, GINGER));
  p.push(B(0, G + 0.75, 0.06, 0.26, 0.24, 0.14, ICING));
  p.push(B(-0.07, G + 0.8, 0.14, 0.05, 0.06, 0.03, "#3a2412"));
  p.push(B(0.07, G + 0.8, 0.14, 0.05, 0.06, 0.03, "#3a2412"));
  p.push(B(0, G + 0.68, 0.14, 0.12, 0.035, 0.03, "#c0392b"));
  // buttons
  p.push(B(0, G + 0.44, 0.1, 0.06, 0.06, 0.03, accent));
  p.push(B(0, G + 0.56, 0.1, 0.06, 0.06, 0.03, accent));
  if (hat) {
    p.push(B(0, G + 0.92, 0, 0.34, 0.12, 0.24, hat));
    p.push(B(0, G + 1.02, -0.04, 0.22, 0.14, 0.2, hat));
    p.push(B(0, G + 1.12, -0.14, 0.12, 0.12, 0.12, ICING));
  }
  if (skating) {
    p.push(B(-0.12, G - 0.07, 0.06, 0.09, 0.06, 0.42, "#9fb0bf"));
    p.push(B(0.12, G - 0.07, -0.06, 0.09, 0.06, 0.42, "#9fb0bf"));
  }
  return p;
}

PROPS.gingerRed = gingerbread(CRIMSON, null, false);
PROPS.gingerGreen = gingerbread(PINE_GREEN, null, false);
PROPS.gingerGold = gingerbread(GOLD, null, false);
PROPS.gingerSanta = gingerbread(ICING, CRIMSON, false);
PROPS.gingerHolly = gingerbread(ICING, SPRUCE, false);
PROPS.skateRed = gingerbread(CRIMSON, CRIMSON, true);
PROPS.skateGreen = gingerbread(GOLD, PINE_GREEN, true);

// ---- Housing density ---------------------------------------------------
// Two more dwelling types so the village can be packed without repeating the
// one chalet silhouette: a three-storey Tudor townhouse and a one-storey
// cottage. Both front (door + lit windows) on +z.
const ROCK = "#4b5a66";
const ROCK_D = "#33414d";
const ROCK_L = "#5d6f7c";

function tudorWindows() {
  const out = [];
  for (const y of [1.05, 2.4]) {
    for (const x of [-1.25, 0, 1.25]) {
      if (y === 1.05 && x === 0) continue;                 // doorway
      out.push(B(x, G + y, 1.8, 0.62, 0.72, 0.12, TIMBER));
      out.push(B(x, G + y + 0.06, 1.86, 0.46, 0.54, 0.1, AMBER, "g"));
    }
  }
  for (const y of [1.05, 2.4]) {
    for (const z of [-0.9, 0.7]) {
      out.push(B(-1.98, G + y, z, 0.12, 0.72, 0.62, TIMBER));
      out.push(B(-2.04, G + y + 0.06, z, 0.1, 0.54, 0.46, AMBER, "g"));
      out.push(B(1.98, G + y, z, 0.12, 0.72, 0.62, TIMBER));
      out.push(B(2.04, G + y + 0.06, z, 0.1, 0.54, 0.46, AMBER, "g"));
    }
  }
  // roof dormer
  out.push(B(0, G + 4.25, 1.45, 1.05, 0.85, 0.95, PLASTER));
  out.push(B(0, G + 5.0, 1.45, 1.2, 0.16, 1.1, TIMBER_D));
  out.push(B(0, G + 5.13, 1.45, 1.1, 0.12, 1.0, SNOW));
  out.push(B(0, G + 4.4, 1.95, 0.52, 0.56, 0.1, AMBER, "g"));
  return out;
}

PROPS.houseTall = [
  B(0, G - 0.05, 0, 4.2, 0.5, 3.8, STONE_D),
  B(0, G + 0.4, 0, 3.9, 3.5, 3.5, PLASTER),
  B(-1.8, G + 0.4, -1.6, 0.28, 3.6, 0.28, TIMBER),
  B(1.8, G + 0.4, -1.6, 0.28, 3.6, 0.28, TIMBER),
  B(-1.8, G + 0.4, 1.6, 0.28, 3.6, 0.28, TIMBER),
  B(1.8, G + 0.4, 1.6, 0.28, 3.6, 0.28, TIMBER),
  B(-0.95, G + 0.4, 1.72, 0.2, 3.5, 0.16, TIMBER),
  B(0.95, G + 0.4, 1.72, 0.2, 3.5, 0.16, TIMBER),
  B(0, G + 1.75, 1.74, 3.9, 0.16, 0.16, TIMBER),
  B(0, G + 2.1, 1.74, 3.9, 0.14, 0.16, TIMBER),
  ...tudorWindows(),
  B(0, G + 3.85, 0, 4.5, 0.2, 4.0, TIMBER_L),
  B(0, G + 4.02, 0, 4.95, 0.55, 4.4, TIMBER_D),
  B(0, G + 4.52, 0, 4.65, 0.16, 4.1, SNOW),
  B(0, G + 4.64, 0, 3.6, 0.6, 3.0, TIMBER_D),
  B(0, G + 5.2, 0, 3.35, 0.16, 2.75, SNOW),
  B(0, G + 5.32, 0, 2.0, 0.55, 1.6, TIMBER_D),
  B(0, G + 5.82, 0, 1.85, 0.18, 1.45, SNOW),
  B(1.25, G + 4.2, -0.6, 0.6, 2.3, 0.6, STONE),
  B(1.25, G + 6.45, -0.6, 0.78, 0.18, 0.78, SNOW),
  B(0, G + 0.42, 1.78, 0.85, 1.35, 0.14, CRIMSON),
  B(0, G + 0.3, 2.1, 1.05, 0.14, 0.55, SNOW),
  B(0, G + 2.05, 1.98, 2.3, 0.1, 0.5, TIMBER),
  B(0, G + 2.32, 2.18, 2.3, 0.46, 0.1, TIMBER_L),
];

PROPS.cottage = [
  B(0, G - 0.04, 0, 3.2, 0.42, 2.9, STONE_D),
  B(0, G + 0.34, 0, 2.9, 1.5, 2.6, PLASTER),
  B(-1.35, G + 0.34, -1.2, 0.24, 1.6, 0.24, TIMBER),
  B(1.35, G + 0.34, -1.2, 0.24, 1.6, 0.24, TIMBER),
  B(-1.35, G + 0.34, 1.2, 0.24, 1.6, 0.24, TIMBER),
  B(1.35, G + 0.34, 1.2, 0.24, 1.6, 0.24, TIMBER),
  B(0, G + 1.15, 1.32, 2.9, 0.14, 0.14, TIMBER),
  B(-0.85, G + 0.95, 1.34, 0.6, 0.66, 0.12, TIMBER),
  B(-0.85, G + 1.0, 1.4, 0.44, 0.5, 0.1, AMBER, "g"),
  B(0.85, G + 0.95, 1.34, 0.6, 0.66, 0.12, TIMBER),
  B(0.85, G + 1.0, 1.4, 0.44, 0.5, 0.1, AMBER, "g"),
  B(0, G + 0.36, 1.32, 0.78, 1.2, 0.14, CRIMSON),
  B(0, G + 1.8, 0, 3.5, 0.18, 3.1, TIMBER_L),
  B(0, G + 1.95, 0, 3.8, 0.5, 3.4, TIMBER_D),
  B(0, G + 2.42, 0, 3.55, 0.16, 3.15, SNOW),
  B(0, G + 2.54, 0, 2.2, 0.45, 1.9, TIMBER_D),
  B(0, G + 2.96, 0, 2.05, 0.16, 1.75, SNOW),
  B(-0.95, G + 2.05, -0.5, 0.5, 1.5, 0.5, STONE),
  B(-0.95, G + 3.5, -0.5, 0.64, 0.16, 0.64, SNOW),
];

// ---- Snowy mountain ----------------------------------------------------
// Far-distance fill. At the distances these stand the camera never resolves
// surface detail, only SILHOUETTE and the light/dark split, so the template
// is built around two things: a dark rock lower two-thirds against a snow
// cap that starts high enough to read, and vertical gullies rather than
// scattered patches. The earlier version capped only the top ~20% and
// scattered four small snow boxes on the faces, which at r=86 blurred into
// a grey-and-white checkerboard wall instead of peaks.
// Widest extent is +/-4.0 (the buttresses), which is what horizon coverage
// is measured against.
PROPS.mountain = [
  B(0, G + 0.0, 0, 7.0, 2.8, 6.2, ROCK_D),
  B(0, G + 2.4, 0, 6.0, 2.6, 5.4, ROCK_D),
  B(0, G + 4.6, 0, 4.9, 2.4, 4.4, ROCK),
  B(0, G + 6.5, 0, 3.8, 2.1, 3.4, SNOW_D),   // snowline
  B(0, G + 8.2, 0, 2.6, 1.9, 2.3, SNOW_D),
  B(0, G + 9.7, 0, 1.4, 1.5, 1.3, SNOW),     // summit
  // Snow gullies run down from the cap into the rock face — vertical runs,
  // so they read as snow clinging to a slope rather than floating blocks.
  B(-1.9, G + 5.4, 1.0, 0.9, 3.6, 0.8, SNOW_D),
  B(1.7, G + 5.8, -0.9, 0.8, 3.4, 0.7, SNOW_D),
  B(-0.7, G + 7.4, -1.3, 0.7, 2.8, 0.6, SNOW),
  // Buttresses widen the foot so neighbouring peaks knit into a ridge.
  B(-3.2, G + 1.2, -1.7, 1.6, 3.0, 1.5, ROCK_D),
  B(3.1, G + 1.5, 1.5, 1.5, 2.8, 1.4, ROCK_D),
];

// ---- Small fill: fences, crates, barrels -------------------------------
PROPS.fence = [
  B(-0.9, G, 0, 0.16, 1.0, 0.16, TIMBER_D),
  B(0.9, G, 0, 0.16, 1.0, 0.16, TIMBER_D),
  B(0, G + 0.72, 0, 1.95, 0.12, 0.1, TIMBER),
  B(0, G + 0.4, 0, 1.95, 0.12, 0.1, TIMBER),
  B(-0.9, G + 1.0, 0, 0.22, 0.12, 0.22, SNOW),
  B(0.9, G + 1.0, 0, 0.22, 0.12, 0.22, SNOW),
];

PROPS.crateStack = [
  B(0, G + 0.3, 0, 0.75, 0.6, 0.75, TIMBER),
  B(0.1, G + 0.9, -0.08, 0.6, 0.6, 0.6, TIMBER_L),
  B(-0.05, G + 0.02, 0.05, 0.85, 0.14, 0.85, SNOW),
  B(0.1, G + 0.62, -0.08, 0.68, 0.12, 0.68, SNOW),
];

PROPS.barrel = [
  B(0, G + 0.42, 0, 0.62, 0.84, 0.62, TIMBER_D),
  B(0, G + 0.2, 0, 0.68, 0.1, 0.68, STONE),
  B(0, G + 0.62, 0, 0.68, 0.1, 0.68, STONE),
  B(0, G + 0.86, 0, 0.56, 0.1, 0.56, SNOW),
];

// ---- Countryside fill --------------------------------------------------
// Packed-snow path tile and a footprint scatter. These are what make the
// open snow read as "people walk here" instead of an empty white floor.
PROPS.pathTile = [
  B(0, G - 0.02, 0, 1.7, 0.1, 1.3, "#dbe4ee"),
  B(0, G + 0.06, 0, 1.5, 0.06, 1.1, "#c9d6e2"),
];

function footprints(seed) {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const h = hash2(seed * 31 + i, i * 17 + 5);
    const x = ((h >>> 3) % 100) / 100 * 2.6 - 1.3;
    const z = i * 0.62 - 1.6 + (((h >>> 9) % 20) - 10) * 0.02;
    const side = i % 2 === 0 ? -0.22 : 0.22;
    out.push(B(x + side, G + 0.02, z, 0.26, 0.06, 0.42, "#b9c8d8"));
  }
  return out;
}
PROPS.footprints = footprints(1);
PROPS.footprints2 = footprints(7);

// Santa's workshop: a long timber hall with a steep snow roof, a lit window
// band, a chimney, and a loading gable. Sits out in the countryside as a
// landmark, not in the square. Front (door + sign) faces +z.
PROPS.workshop = [
  B(0, G - 0.1, 0, 13.5, 0.7, 9.5, STONE_D),                    // foundation
  B(0, G + 0.6, 0, 12.8, 3.6, 8.8, TIMBER_D),                   // hall body
  B(0, G + 1.5, 0, 13.2, 1.5, 8.4, TIMBER),                      // banding
  ...[-5.9, 5.9].flatMap((x) =>
    [-1.6, 0, 1.6].map((z) => B(x, G + 1.4, z, 0.4, 3.8, 0.4, TIMBER_L))),
  B(0, G + 4.3, 0, 13.8, 0.28, 9.4, TIMBER_L),                   // eave
  B(0, G + 4.55, 0, 14.4, 0.9, 9.8, TIMBER_D),                   // roof low tier
  B(0, G + 5.4, 0, 13.4, 0.2, 9.0, SNOW),
  B(0, G + 5.6, 0, 11.0, 0.9, 7.4, TIMBER_D),                    // roof mid tier
  B(0, G + 6.45, 0, 10.2, 0.2, 6.8, SNOW),
  B(0, G + 6.65, 0, 7.0, 0.85, 4.8, TIMBER_D),                   // roof crest
  B(0, G + 7.45, 0, 6.4, 0.2, 4.4, SNOW),
  B(-4.2, G + 5.2, -1.4, 1.1, 3.4, 1.1, STONE),                  // chimney
  B(-4.2, G + 8.55, -1.4, 1.35, 0.2, 1.35, SNOW),
  // lit window band along the front
  ...[-4.8, -2.4, 2.4, 4.8].flatMap((x) => [
    B(x, G + 2.5, 4.45, 1.5, 1.5, 0.16, TIMBER),
    B(x, G + 2.55, 4.55, 1.2, 1.2, 0.12, AMBER, "g"),
    B(x, G + 3.35, 4.5, 1.6, 0.16, 0.3, SNOW),
  ]),
  // loading door + sign gable
  B(0, G + 0.9, 4.4, 3.0, 2.4, 0.2, CRIMSON),
  B(0, G + 2.2, 4.55, 3.2, 0.18, 0.3, SNOW),
  B(0, G + 3.7, 4.6, 4.2, 0.7, 0.22, TIMBER_L),
  B(0, G + 3.7, 4.72, 3.6, 0.44, 0.1, GOLD, "g"),
  B(-1.9, G + 4.4, 4.5, 0.22, 0.9, 0.22, TIMBER_D),
  B(1.9, G + 4.4, 4.5, 0.22, 0.9, 0.22, TIMBER_D),
  // side windows
  ...[-2.6, 0, 2.6].flatMap((z) => [
    B(-6.45, G + 2.5, z, 0.16, 1.4, 1.3, TIMBER),
    B(-6.55, G + 2.55, z, 0.12, 1.1, 1.05, AMBER, "g"),
    B(6.45, G + 2.5, z, 0.16, 1.4, 1.3, TIMBER),
    B(6.55, G + 2.55, z, 0.12, 1.1, 1.05, AMBER, "g"),
  ]),
];

// A small croft: cottage plus its own yard, for the outlying farms.
PROPS.croft = [
  ...PROPS.cottage,
  B(2.6, G + 0.5, 2.4, 1.6, 1.0, 1.6, TIMBER_D),                 // shed
  B(2.6, G + 1.15, 2.4, 1.9, 0.2, 1.9, SNOW),
  B(-2.8, G + 0.3, 2.6, 1.2, 0.7, 1.2, TIMBER),
];

// Tunnel portal the running line passes through. Placed unrotated on the
// line: the piers sit either side of the track and the arch spans it.
PROPS.portal = [
  B(-2.1, G + 1.7, 0, 1.5, 3.8, 2.8, STONE),
  B(2.1, G + 1.7, 0, 1.5, 3.8, 2.8, STONE),
  B(-2.1, G + 3.7, 0, 1.7, 0.3, 3.0, SNOW),
  B(2.1, G + 3.7, 0, 1.7, 0.3, 3.0, SNOW),
  B(0, G + 4.1, 0, 5.8, 1.2, 3.0, STONE_D),
  B(0, G + 4.85, 0, 6.2, 0.3, 3.4, SNOW),
  B(0, G + 4.4, 1.5, 2.4, 0.8, 0.3, TIMBER_L),
  B(0, G + 4.4, 1.68, 1.9, 0.5, 0.12, GOLD, "g"),
];


// ---- Placement plan ----------------------------------------------------
// [prop, x, z, rotation(deg), scale]. North is -z. This single table is the
// composition: chalets and the great fir across the north, stalls down the
// east side, pond and snowman along the south, station and track bed in the
// south-east corner, conifer slopes and a far ridge closing the ring.
/** @type {XmasPlacement[]} */
const PLAN = [
  // north: chalet row (fronts face the square) + the decorated great fir
  ["chalet", -13.6, -13.0, 0, 1.0],
  ["chalet", -7.2, -14.8, 0, 0.9],
  ["chalet", 6.5, -14.8, 0, 0.9],
  ["chalet", 12.15, -13.0, 0, 1.0],
  ["firGreat", 0, -12.4, 0, 2.3],
  ["fir", -0.6, -12.2, 0, 1.1],
  ["fir", 3.8, -12.2, 0, 1.1],
  ["fir", -14.52, -16.02, 0, 1.25],
  ["fir", 12.92, -18.82, 0, 1.25],
  ["fir", -17.55, -10.23, 0, 1.5],
  ["fir", 24.1, -10.6, 0, 1.5],

  // lantern walk along the north edge of the square
  ["lantern", -11.4, -9.6, 0, 1],
  ["lantern", -3.4, -9.2, 0, 1],
  ["lantern", 3.4, -9.2, 0, 1],
  ["lantern", 10.83, -9.03, 0, 1],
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
  ["bench", -5.2, 15.4, 180, 1],
  ["bench", -3.2, 15.4, 180, 1],
  ["bench", 10.2, 13.6, 180, 0.9],

  // s-e: the station, platform edge facing the track bed
  ["station", 11.4, 13.2, 0, 1],

  // west + south conifer slopes
  ["fir", -13.98, -6.07, 0, 1.6],
  ["fir", -14, -2.4, 0, 1.8],
  ["fir", -13.6, 1.6, 0, 1.5],
  ["fir", -19.42, 6.32, 0, 1.7],
  ["fir", -13.2, 6.6, 0, 1.2],
  ["fir", -20.11, -7.94, 0, 1.9],
  ["fir", -20.58, 8.84, 0, 1.6],
  ["fir", -15.6, 11.4, 0, 1.4],
  ["fir", -10.8, 14.2, 0, 1.3],
  ["fir", 2.6, 15.2, 0, 1.25],
  ["fir", 6.17, 13.42, 0, 1.1],
  ["fir", 19.8, 13.4, 0, 1.35],
];

// ---- Density fill ------------------------------------------------------
// The apron is wide; leaving it bare is what made the first pass read as a
// few buildings in a field. This table packs the ring around the plaza with
// housing, fences, freight and gingerbread folk so there is no dead ground.
/** @type {XmasPlacement[]} */
const FILL = [
  // north: a second row of townhouses behind the chalets, closing the square
  ["houseTall", -18.5, -20.2, 18, 1.0],
  ["houseTall", -11.2, -21.8, 0, 1.05],
  ["houseTall", -3.6, -21.8, -8, 1.0],
  ["houseTall", 3.6, -21.8, 8, 1.0],
  ["houseTall", 11.0, -21.8, 0, 1.05],
  ["houseTall", 22.0, -19.2, -18, 1.0],
  ["cottage", -19.8, -13.0, 35, 1.0],
  ["cottage", -24.2, -24.5, 18, 0.95],
  ["cottage", 26.2, -13.2, -15, 0.95],
  ["cottage", 22.2, -12.8, 0, 1.0],

  // west flank: dwellings and yards running down the slope
  ["houseTall", -20.2, -2.0, 90, 0.95],
  ["cottage", -19.4, -6.6, 90, 1.0],
  ["cottage", -19.0, 2.6, 90, 0.95],
  ["cottage", -18.6, 6.8, 100, 0.9],
  ["fence", -16.6, -4.4, 78, 1],
  ["fence", -15.8, -0.4, 84, 1],
  ["fence", -15.2, 3.4, 96, 1],
  ["fence", -14.8, 7.4, 100, 1],
  ["crateStack", -17.6, -8.8, 20, 1],
  ["barrel", -14.6, -3.0, 0, 1],
  ["barrel", -14.2, 5.0, 40, 1],

  // south: the near bank of the pond, packed with village life
  ["cottage", -18.2, 14.6, -170, 1.0],
  ["cottage", -13.0, 17.4, -175, 0.95],
  ["houseTall", -7.4, 18.6, 180, 1.0],
  ["cottage", -1.2, 18.2, 180, 0.95],
  ["cottage", 5.6, 18.4, 175, 1.0],
  ["fence", -16.0, 12.6, -160, 1],
  ["fence", -10.4, 16.8, 175, 1],
  ["fence", 1.8, 16.4, -170, 1],
  ["fence", 8.4, 16.6, 170, 1],
  ["crateStack", -11.2, 15.8, -25, 1],
  ["crateStack", 3.4, 16.8, 15, 1],
  ["barrel", -9.2, 16.4, 30, 1],
  ["barrel", 7.2, 17.2, -20, 1],

  // east: the railway quarter — freight and yards beside the running line
  ["cottage", 21.51, -6.94, -90, 0.95],
  ["cottage", 21.8, -2.6, -90, 1.0],
  ["cottage", 21.8, 3.4, -90, 0.95],
  ["crateStack", 19.4, -11.4, 10, 1],
  ["crateStack", 19.6, 0.6, -15, 1],
  ["barrel", 19.77, -5.63, 0, 1],
  ["barrel", 19.4, 5.8, 25, 1],
  ["fence", 19.36, -13.13, -80, 1],

  // gingerbread skaters on the pond ice (lift = ice surface + blade seat)
  ["skateRed", -6.6, 12.0, 40, 1.15, 0.3],
  ["skateGreen", -3.2, 13.2, -60, 1.1, 0.3],
  ["skateRed", -5.0, 14.2, 120, 1.15, 0.3],
  ["skateGreen", -1.8, 11.6, -30, 1.1, 0.3],
  ["skateRed", -7.4, 13.4, 150, 1.1, 0.3],
  ["skateGreen", -4.2, 12.4, -100, 1.15, 0.3],
  ["skateRed", -2.4, 14.0, 70, 1.1, 0.3],
];

// The train: locomotive leading, tender, two lit carriages, standing on the
// running line just short of the switch at the station.
/** @type {XmasPlacement[]} */
const TRAIN = [
  ["locomotive", 16.6, 6.0, 0, 1.0],
  ["tender", 16.6, 1.8, 0, 1.0],
  ["carriage", 16.6, -2.4, 0, 1.0],
  ["carriage", 16.6, -7.0, 0, 1.0],
];

// ---- The mountain range ------------------------------------------------
// Owner directive (Dusk, #250 review): the peaks are not a decoration parked
// at the village radius — they are the FILL for the negative space behind the
// village. So this is a closed ring of overlapping peaks at two depths, with
// no gaps left for bare sky to show through between them.
//
// Sizing is camera-driven, not apron-driven. Measured frame ceilings (max
// world y still inside the frame) at the poses a reviewer actually uses:
//   el 25deg / dist 40 -> ~16 units across H 30..110
//   el 18deg / dist 60 -> ~22 units at H 30, ~28 at H 110
//   el 41deg / dist 60 -> ~24 units at H 60, ~18 at H 80
// The `mountain` template tips out at 10.3 units at s=1, so the high band is
// scaled to top at ~27-34 units: tall enough that at every zoomed-out pose it
// reaches or overshoots the top of frame — which is what kills the empty band —
// instead of sitting below it with dead sky above.
//
// Angular spacing is set from the base width so consecutive peaks overlap:
// arc = r * dtheta must stay under 7.0 * scale (the template's base width).
/** @type {{r:number,n:number,sMin:number,sMax:number,northBoost:number,jit:number}[]} */
const RANGE_BANDS = [
  // Near ridge: forested foothills, the first layer of the backdrop.
  // The spread is deliberately wide (1.8x between shortest and tallest) so
  // the skyline undulates. A narrow band like 1.25..1.75 puts every peak at
  // the same height and the ring reads as a flat-topped wall, which is the
  // defect the low-elevation screenshots showed.
  { r: 56, n: 64, sMin: 1.15, sMax: 2.10, northBoost: 0.30, jit: 3 },
  // High alpine wall: the far range. 2x height spread, with the north
  // boosted hardest so the tallest mass sits behind the village.
  { r: 86, n: 64, sMin: 1.70, sMax: 3.40, northBoost: 0.55, jit: 3 },
];

// Deterministic bearing wobble, kept deliberately tiny. An earlier value of
// 0.0016 swung each peak by up to +/-4.6deg against a ~8deg spacing, which
// opened bare-sky holes between neighbours — exactly the defect the horizon
// contract exists to catch.
const RANGE_WOBBLE = 0.00016;

/**
 * Every peak that survives the pass carve, carrying the bearing and radius the
 * horizon-coverage contract is measured from, so the placement and the
 * coverage assertion can never drift apart.
 * @returns {{band:number,a:number,rr:number,s:number,x:number,z:number,rot:number}[]}
 */
function rangeRecords() {
  /** @type {{band:number,a:number,rr:number,s:number,x:number,z:number,rot:number}[]} */
  const out = [];
  RANGE_BANDS.forEach((band, bi) => {
    for (let i = 0; i < band.n; i++) {
      // Angle measured clockwise from north (-z), with a small deterministic
      // wobble so the ring does not read as a gear.
      const a = (i / band.n) * Math.PI * 2 + ((hash2(i, band.r) % 100) - 50) * RANGE_WOBBLE;
      const h = hash2(i * 7 + 11, band.r * 3);
      // North is the alpine backdrop; the flanks and the south step down so
      // the tall mass sits behind the village, not in front of it.
      const northness = Math.max(0, Math.cos(a));
      const s = band.sMin + (((h >>> 5) % 100) / 100) * (band.sMax - band.sMin)
        + northness * band.northBoost;
      const rr = band.r + ((h >>> 9) % (band.jit * 2 + 1)) - band.jit;
      const x = Math.sin(a) * rr, z = -Math.cos(a) * rr;
      // Carve the railway pass: the running line threads the range here rather
      // than colliding with it, so the gap reads as a valley, not a hole.
      if (Math.abs(x - TRACK.v.x) < TRACK.pass) continue;
      out.push({ band: bi, a, rr, s, x, z, rot: (h >>> 13) % 360 });
    }
  });
  return out;
}

/** @returns {XmasPlacement[]} */
function rangePlacements() {
  return rangeRecords().map((p) => ["mountain", p.x, p.z, p.rot, p.s]);
}

// Half-width of the mountain template at its widest (the buttresses at
// +/-4.0, conservatively taken as 3.9). Horizon coverage is measured with
// this, not the 7.0 nominal base, because the buttresses are what knit
// neighbouring peaks into a continuous ridge.
const MOUNTAIN_BASE_HALF = 3.9;

/**
 * Azimuth buckets (2.5deg each) where a band leaves bare sky showing, minus
 * the buckets the railway pass deliberately opens. The owner directive is
 * that the range fills the horizon as a wall rather than standing as separate
 * blocks with air between them, so this is asserted, not eyeballed.
 * @param {number} bandIndex
 * @returns {number[]} uncovered azimuths in degrees
 */
function horizonGaps(bandIndex) {
  const BUCKETS = 144;
  const cov = new Array(BUCKETS).fill(false);
  for (const p of rangeRecords()) {
    if (p.band !== bandIndex) continue;
    const half = Math.asin(Math.min(1, (MOUNTAIN_BASE_HALF * p.s) / p.rr));
    for (let b = 0; b < BUCKETS; b++) {
      const ang = (b / BUCKETS) * Math.PI * 2;
      let d = Math.abs(ang - p.a) % (Math.PI * 2);
      if (d > Math.PI) d = Math.PI * 2 - d;
      if (d <= half) cov[b] = true;
    }
  }
  const band = RANGE_BANDS[bandIndex];
  const gaps = [];
  for (let b = 0; b < BUCKETS; b++) {
    const ang = (b / BUCKETS) * Math.PI * 2;
    if (Math.abs(band.r * Math.sin(ang) - TRACK.v.x) < TRACK.pass + 1) continue;
    if (!cov[b]) gaps.push(Math.round(b * 2.5));
  }
  return gaps;
}

// The crowd: gingerbread folk walking the plaza edge. They are laid on the
// four walks that ring the playfield (never on the board itself) and are
// filtered against the stalls, lanterns, station deck and railway so nobody
// is born inside a building.
const CROWD_KINDS = ["gingerRed", "gingerGreen", "gingerGold", "gingerSanta", "gingerHolly"];
// [x, z, radius] — things the crowd must not stand on.
const CROWD_BLOCKED = [
  [12.8, -5.6, 2.4], [12.8, -0.2, 2.4], [12.8, 5.2, 2.4],
  [-11.4, -9.6, 1.5], [-3.4, -9.2, 1.5], [3.4, -9.2, 1.5], [11.4, -9.6, 1.5],
  [11.5, -2.9, 1.5], [11.5, 2.5, 1.5],
  [11.4, 13.2, 4.2],
];

function crowdBlocked(x, z) {
  for (const [bx, bz, br] of CROWD_BLOCKED) {
    if (Math.hypot(x - bx, z - bz) < br) return true;
  }
  return false;
}

/**
 * Lay `n` folk along a straight walk, facing `deg`, with a deterministic
 * pick of coat, scale and a small jitter so the crowd is not a firing line.
 */
function walk(name, x0, z0, x1, z1, n, deg, base) {
  /** @type {XmasPlacement[]} */
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const h = ((i * 2654435761) ^ (x0 * 40503) ^ (z0 * 2246822519)) >>> 0;
    const x = x0 + (x1 - x0) * t + ((h >>> 3) % 9) * 0.18 - 0.72;
    const z = z0 + (z1 - z0) * t + ((h >>> 7) % 9) * 0.18 - 0.72;
    const kind = CROWD_KINDS[h % CROWD_KINDS.length];
    const s = base + ((h >>> 11) % 100) / 500;
    const turn = deg + ((h >>> 15) % 60) - 30;
    if (crowdBlocked(x, z)) continue;
    // Nobody stands on the railway. The old guard here was
    // `x > 14.6 && z < 11.5`, which missed the station spur entirely and
    // left a gingerbread figure on the berth track at (13.4, 9.4).
    if (inTrainCorridor(kind, x, z, turn, s)) continue;
    out.push([kind, x, z, turn, s]);
  }
  return out;
}

function crowdPlacements() {
  return [
    // north + south walks, running the full width of the square
    ...walk("n", -13.4, -9.6, 13.4, -9.6, 15, 180, 1.08),
    ...walk("s", -13.4, 9.4, 13.4, 9.4, 15, 0, 1.08),
    // east + west walks, running the depth of the square
    ...walk("e", 12.2, -7.4, 12.2, 7.4, 9, -90, 1.05),
    ...walk("w", -12.2, -7.4, -12.2, 7.4, 9, 90, 1.05),
    // a second rank behind the north walk, at the chalet frontage
    ...walk("n2", -12.0, -11.2, 12.0, -11.2, 12, 180, 1.0),
  ];
}

// ---- Absolute ground work ----------------------------------------------
// The apron, the track bed and the pond are not props: they are the ground the
// village sits on, so they are authored in world space rather than placed.

const BOARD_X = 10.5, BOARD_Z = 7.5;   // playfield half-extents (22x16 cells)
const APRON_STEP = 5, APRON_REACH = 30;

// How far the ground has to reach. Measured against the real camera
// (renderer.js: PerspectiveCamera(45, 22/16, 0.1, 220), pose at
// target + (sin az cos el, sin el, cos az cos el) * dist * 1.0545):
//   default pose (el 41deg, dist 23) -> visible ground radius ~39
//   max zoom-out at default el       -> visible ground radius ~103
//   low elevation (el 18.3deg)      -> ground runs to the far clip
// Stopping the snow at r=30 is exactly what left the void beyond the slab
// edge, so the plain is carried out to WORLD_REACH in coarse LOD bands.
const WORLD_REACH = 136;
// One continuous coarse grid instead of annulus-culled bands. Culling by
// CENTRE radius left 1764 uncovered sample points across r30..112 (measured
// with aproncover.py) — those were the uniformly-black cells in the
// screenshots, holes in the ground plane, not sky. A slab is now dropped
// only when it is entirely inside the near apron (redundant) or entirely
// outside the world reach (unreachable), so the plane tiles with no gaps.
// The top sits 0.15 under the near apron so overlap never z-fights.
const FAR_PLAIN = { step: 16, size: 16.4 };

// Deterministic per-cell hash: same world, same numbers, every run.
function hash2(x, z) {
  return ((x * 73856093) ^ (z * 19349663)) >>> 0;
}

// issue #250: the village apron slabs (5.6u wide, step 5) are dropped when
// their CENTRE sits inside the board rect. Slabs straddling the arena edge
// (centres at |x|=10/12.5, |z|=7.5/10) were kept and drew their far half
// UNDER the arena field — with the apron's dimmer snow (#cbd8e3) showing
// through the 0.04u seams between the 0.96-scale arena tiles as the torn,
// stair-stepped boundary. Drop by FOOTPRINT overlap instead: a slab that
// touches the board yields the whole tile to the arena field, whose own
// tiles run edge-to-edge to |x|=10.5, |z|=7.5.
/** @param {number} x @param {number} z @param {number} half @returns {boolean} */
function apronOverlapsBoard(x, z, half) {
  return Math.abs(x) - half <= BOARD_X && Math.abs(z) - half <= BOARD_Z;
}

/**
 * The ground plane as {x, z, size} rectangles, before they become boxes.
 * Exposed so the coverage contract can be asserted against the exact slabs
 * that get drawn rather than a copy of the generation logic that can drift.
 * @returns {{x:number,z:number,size:number}[]}
 */
function groundSlabs() {
  /** @type {{x:number,z:number,size:number}[]} */
  const out = [];
  for (let x = -30; x <= 30; x += APRON_STEP) {
    for (let z = -30; z <= 30; z += APRON_STEP) {
      if (apronOverlapsBoard(x, z, 2.8)) continue;
      if (Math.hypot(x, z) > APRON_REACH) continue;
      out.push({ x, z, size: 5.6 });
    }
  }
  const s2 = FAR_PLAIN.size / 2;
  const lim = Math.ceil(WORLD_REACH / FAR_PLAIN.step) * FAR_PLAIN.step;
  for (let x = -lim; x <= lim; x += FAR_PLAIN.step) {
    for (let z = -lim; z <= lim; z += FAR_PLAIN.step) {
      const ax = Math.abs(x), az = Math.abs(z);
      // Entirely inside the near apron: redundant, drop it.
      if (Math.hypot(ax + s2, az + s2) <= APRON_REACH) continue;
      // Entirely beyond the world: unreachable, drop it.
      if (Math.hypot(Math.max(ax - s2, 0), Math.max(az - s2, 0)) >= WORLD_REACH) continue;
      out.push({ x, z, size: FAR_PLAIN.size });
    }
  }
  return out;
}

// Snow apron: chunky slabs near the village, then one continuous coarse
// plain out to the fog line, skipping the playfield itself. The tint
// alternates by hash so the plain reads as wind-swept snow rather than one
// uniform sheet. The far plain sits 0.05 under the near apron's top so the
// two never z-fight where they overlap.
function apronBoxes() {
  const out = [];
  for (let x = -30; x <= 30; x += APRON_STEP) {
    for (let z = -30; z <= 30; z += APRON_STEP) {
      if (apronOverlapsBoard(x, z, 2.8)) continue;
      if (Math.hypot(x, z) > APRON_REACH) continue;
      out.push(B(x, G - 1.2, z, 5.6, 1.2, 5.6, SNOW_D));
    }
  }
  for (const s of groundSlabs()) {
    if (s.size !== FAR_PLAIN.size) continue;
    const h = hash2(s.x, s.z);
    const c = h % 5 === 0 ? SNOW : (h % 3 === 0 ? "#dfe8f1" : SNOW_D);
    out.push(B(s.x, G - 1.15, s.z, s.size, 1.0, s.size, c));
  }
  return out;
}

// Terraced snow banks closing the apron on the far and flank sides, so the
// village sits in an alpine bowl rather than on a flat slab.
function bermBoxes() {
  return [
    B(0, G + 0.35, -19.6, 46, 1.1, 5.2, SNOW_D),
    B(0, G + 0.92, -22.4, 46, 1.9, 4.4, SNOW),
    B(-20.8, G + 0.3, 0, 5.2, 1.0, 42, SNOW_D),
    B(-23.6, G + 0.8, 0, 4.4, 1.7, 42, SNOW),
    B(20.8, G + 0.3, 2.0, 5.2, 1.0, 38, SNOW_D),
    B(23.6, G + 0.8, 2.0, 4.4, 1.7, 38, SNOW),
    B(-1.0, G + 0.28, 20.4, 44, 0.9, 5.0, SNOW_D),
    B(-1.0, G + 0.78, 23.0, 44, 1.6, 4.2, SNOW),
  ];
}

// Steam-train running line. This is a THROUGH line, not a stub: it carries the
// full depth of the visible world so M2 can drive the train past the village
// as the one object that moves as time passes, and it threads the mountain
// ring through a carved pass instead of dying at a buffer stop. The short arm
// into the station is the berth; the long arm is the line.
const TRACK = {
  v: { x: 16.6, z0: -96, z1: 96 },
  h: { z: 9.6, x0: 12.6, x1: 16.6 },
  pass: 10,                       // half-width of the gap carved through the range
};

// Protected railway right-of-way. A prop is inside the corridor when its OWN
// footprint — rotated by its placement turn and scaled — reaches within
// TRAIN_VERGE of the running line or the station spur.
//
// This is measured against the prop's nearest edge rather than its centre on
// purpose. The village was authored before the through line existed, and a
// centre-point test admits far less than a chalet's eave or a fat fir's
// canopy actually reach: six hand-placed props and three generated firs ended
// up over the rails, one fir growing straight through the locomotive at
// (16.6, 7.4). Every placement path now consults this.
const TRAIN_HALF = 1.3;             // widest train part (locomotive cab roof)
const TRAIN_VERGE = 0.4;            // visible clear band beside the moving train
const TRAIN_CORRIDOR = TRAIN_HALF + TRAIN_VERGE;

/**
 * Half-extents of a prop's local AABB, measured from its authored boxes.
 * @param {string} name prop key into PROPS
 * @returns {{hx: number, hz: number} | null}
 */
function propHalf(name) {
  const boxes = PROPS[name];
  if (!boxes) return null;
  let hx = 0, hz = 0;
  for (const b of boxes) {
    hx = Math.max(hx, Math.abs(b.x) + Math.abs(b.sx) / 2);
    hz = Math.max(hz, Math.abs(b.z) + Math.abs(b.sz) / 2);
  }
  return { hx, hz };
}

// Roof overhang allowance: chalet and cottage roofs extend beyond the walls by
// this much on each side. The footprint rect measures wall extents, but trees
// must clear the visual silhouette or houses read as merging into the treeline.
const ROOF_OVERHANG = 0.35;

/**
 * Visual (roof-adjusted) half-extents for building clearance.
 * @param {{hx: number, hz: number}} h logical half-extents
 * @returns {{hx: number, hz: number}} widened extents
 */
function visualHalf(h) {
  return { hx: h.hx + ROOF_OVERHANG, hz: h.hz + ROOF_OVERHANG };
}

/**
 * True when a prop's rotated, scaled footprint reaches into the railway
 * right-of-way (the through line or the station spur).
 * @param {string} name prop key into PROPS
 * @param {number} x
 * @param {number} z
 * @param {number} [deg] placement turn
 * @param {number} [s] placement scale
 * @returns {boolean}
 */
function inTrainCorridor(name, x, z, deg = 0, s = 1) {
  const { hx, hz } = propHalf(name) || { hx: 0, hz: 0 };
  const a = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a));
  const rx = (hx * c + hz * sn) * s;
  const rz = (hx * sn + hz * c) * s;
  const v = TRACK.v, spur = TRACK.h;
  if (z > v.z0 && z < v.z1 && Math.abs(x - v.x) - rx < TRAIN_CORRIDOR) return true;
  if (x > spur.x0 && x < spur.x1 && Math.abs(z - spur.z) - rz < TRAIN_CORRIDOR) return true;
  return false;
}

// ---- Door frontage -----------------------------------------------------
// Every dwelling's door sits on its local +z face. The apron of ground
// straight outside that door has to stay walkable, and the village was
// authored with no notion of it: 27 of 31 frontages had something standing
// in them, 48 of them trees. A fir parked in a doorway reads as a house
// nobody can leave.
//
// `z` is the local door plane and `w` the door width, read off the CRIMSON
// door box in each template. `croft` inherits `cottage`'s door verbatim.
const DOORFRONT = {
  chalet: { z: 1.90, w: 0.90 },
  houseTall: { z: 1.78, w: 0.85 },
  cottage: { z: 1.32, w: 0.78 },
  croft: { z: 1.32, w: 0.78 },
  workshop: { z: 4.40, w: 3.00 },
};
const DOOR_APPROACH = 2.4;   // ground kept clear straight out from the door
const DOOR_SIDE = 0.55;      // extra half-width each side of the door

/**
 * Separating-axis test between two oriented boxes in the XZ plane. Each box
 * is centre + half-extents + a turn in degrees, on the same convention as
 * `place()`: local +z maps to (sin deg, cos deg).
 * @param {{x: number, z: number, hx: number, hz: number, deg: number}} a
 * @param {{x: number, z: number, hx: number, hz: number, deg: number}} b
 * @returns {boolean}
 */
function obbOverlap(a, b) {
  const ar = (a.deg * Math.PI) / 180, br = (b.deg * Math.PI) / 180;
  // World-space face normals of a box drawn with yaw=deg, matching `emit`'s
  // transform (local +x -> (cos, -sin), local +z -> (sin, cos)) and three.js
  // rotation.set(0, ry, 0).
  const e1a = [Math.cos(ar), -Math.sin(ar)], e2a = [Math.sin(ar), Math.cos(ar)];
  const e1b = [Math.cos(br), -Math.sin(br)], e2b = [Math.sin(br), Math.cos(br)];
  for (const [nx, nz] of [e1a, e2a, e1b, e2b]) {
    const ra = a.hx * Math.abs(nx * e1a[0] + nz * e1a[1]) + a.hz * Math.abs(nx * e2a[0] + nz * e2a[1]);
    const rb = b.hx * Math.abs(nx * e1b[0] + nz * e1b[1]) + b.hz * Math.abs(nx * e2b[0] + nz * e2b[1]);
    if (Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz) > ra + rb) return false;
  }
  return true;
}

/**
 * The walking apron outside a building's door, as an oriented box in world
 * space, or null when the prop has no door.
 * @returns {{x: number, z: number, hx: number, hz: number, deg: number} | null}
 */
function doorFrontage(name, x, z, deg = 0, s = 1) {
  const df = DOORFRONT[name];
  if (!df) return null;
  const ry = (deg * Math.PI) / 180;
  const reach = (df.z + DOOR_APPROACH / 2) * s;
  return {
    x: x + Math.sin(ry) * reach,
    z: z + Math.cos(ry) * reach,
    hx: (df.w / 2 + DOOR_SIDE) * s,
    hz: (DOOR_APPROACH / 2) * s,
    deg,
  };
}

/**
 * Every door apron the village actually has. Built from the hand-authored
 * dwelling tables only — the generators never place a building, so this
 * does not close a loop back through `allPlacements()`.
 * @returns {{x: number, z: number, hx: number, hz: number, deg: number, owner: string}[]}
 */
function buildingFrontages() {
  const out = [];
  for (const table of [PLAN, FILL, CROFT_TABLE]) {
    for (const row of table) {
      const [name, x, z, deg = 0, s = 1] = row;
      const f = doorFrontage(name, x, z, deg, s);
      if (f) out.push({ ...f, owner: name });
    }
  }
  const w = doorFrontage("workshop", WORKSHOP.x, WORKSHOP.z, WORKSHOP.deg, WORKSHOP.s);
  if (w) out.push({ ...w, owner: "workshop" });
  return out;
}

/**
 * True when a candidate prop's footprint reaches into somebody's doorway.
 * Buildings are exempt from each other's aprons: houses abutting in a tight
 * square is village geography, and enforcing it would push dwellings out of
 * the composition. Trees, clutter and rolling stock are not exempt.
 * @param {string} name
 * @param {number} x
 * @param {number} z
 * @param {number} [deg]
 * @param {number} [s]
 * @returns {boolean}
 */
function blocksDoorFront(name, x, z, deg = 0, s = 1) {
  if (DOORFRONT[name]) return false;
  const h = propHalf(name);
  if (!h) return false;
  const box = { x, z, hx: h.hx * s, hz: h.hz * s, deg };
  for (const f of buildingFrontages()) {
    if (obbOverlap(f, box)) return true;
  }
  return false;
}

// ---- Resident walk network --------------------------------------------
// The gingerbread folk are the village's residents, so they need somewhere
// to walk that is actually walkable. Rather than hand-authoring routes, the
// village exposes its door aprons, market walks and haunts as nodes and the
// rig walks a graph over them whose edges have been checked, once, against
// the real geometry: an edge exists only if nothing solid stands along it.

/**
 * The same apron projection as `doorFrontage`, but also carrying the unit
 * outward vector so a resident can be stood just outside the threshold.
 * @returns {{x:number,z:number,hx:number,hz:number,deg:number,
 *   doorX:number,doorZ:number,outX:number,outZ:number} | null}
 */
function doorApproach(name, x, z, deg = 0, s = 1) {
  const df = DOORFRONT[name];
  if (!df) return null;
  const r = (deg * Math.PI) / 180;
  const outX = Math.sin(r), outZ = Math.cos(r);
  return {
    ...doorFrontage(name, x, z, deg, s),
    doorX: x + outX * df.z * s,
    doorZ: z + outZ * df.z * s,
    outX, outZ,
  };
}

/** Solid building footprints, for keeping a walking line out of a wall. */
/**
 * The village walkway, stated as geometry rather than discovered from the
 * props. Four street legs plus a lane from every front door to the street.
 * Anything planted inside this is a tree in the road: it gets moved out
 * (or dropped if it cannot be), which is what keeps doors reachable and
 * residents from having to shoulder through a conifer to get to work.
 */
const STREET_LEGS = [
  [-16, -9.0, 16, -9.0],   // north walk, chalet frontage
  [-16, 9.0, 16, 9.0],     // south walk, near bank
  [-11.0, -16, -11.0, 16], // west walk
  [11.0, -16, 11.0, 16],   // east walk
];
const STREET_HALF = 1.25;
const LANE_HALF = 1.15;

function closestOnSeg(px, pz, x0, z0, x1, z1) {
  const dx = x1 - x0, dz = z1 - z0;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x0) * dx + (pz - z0) * dz) / len2));
  const x = x0 + dx * t, z = z0 + dz * t;
  return { x, z, d: Math.hypot(px - x, pz - z) };
}

function keepClearSegments() {
  const segs = STREET_LEGS.map((s) => ({ x0: s[0], z0: s[1], x1: s[2], z1: s[3], half: STREET_HALF }));
  for (const table of [PLAN, FILL]) {
    for (const [name, x, z, deg = 0, s = 1] of table) {
      if (!DOORFRONT[name]) continue;
      const a = doorApproach(name, x, z, deg, s);
      if (!a) continue;
      let best = null, bd = Infinity;
      for (const L of STREET_LEGS) {
        const p = closestOnSeg(a.doorX, a.doorZ, L[0], L[1], L[2], L[3]);
        if (p.d < bd) { bd = p.d; best = p; }
      }
      if (!best) continue;
      segs.push({ x0: a.doorX, z0: a.doorZ, x1: best.x, z1: best.z, half: LANE_HALF });
    }
  }
  return segs;
}

let placementCache = null;
function buildingFootprints() {
  const out = [];
  for (const [name, x, z, deg = 0, s = 1] of allPlacements()) {
    if (!DOORFRONT[name]) continue;
    const h = propHalf(name);
    if (!h) continue;
    out.push({ x, z, hx: h.hx * s, hz: h.hz * s, deg });
  }
  return out;
}

/** True when a point with this half-footprint is inside the railway right-of-way. */
function corridorBlocked(x, z, pad) {
  const v = TRACK.v, spur = TRACK.h;
  if (z > v.z0 && z < v.z1 && Math.abs(x - v.x) - pad < TRAIN_CORRIDOR) return true;
  if (x > spur.x0 && x < spur.x1 && Math.abs(z - spur.z) - pad < TRAIN_CORRIDOR) return true;
  return false;
}

/**
 * Minimum translation vector to separate two OBBs. Returns null if they don't overlap.
 * @param {{x:number, z:number, hx:number, hz:number, deg:number}} a
 * @param {{x:number, z:number, hx:number, hz:number, deg:number}} b
 * @returns {{dx: number, dz: number, depth: number} | null}
 */
function obbMTV(a, b) {
  const ar = (a.deg * Math.PI) / 180, br = (b.deg * Math.PI) / 180;
  // SAT axes: the world-space face normals of each OBB. These MUST use the same
  // convention as the overlap predicate the layout is validated against
  // (verify-buildings.mjs): local x -> (cos r, sin r), local z -> (-sin r, cos r).
  // A mismatched handedness here makes the pass "converge" while overlapping
  // pairs remain — the exact failure this pass exists to prevent.
  const e1a = [Math.cos(ar), -Math.sin(ar)], e2a = [Math.sin(ar), Math.cos(ar)];
  const e1b = [Math.cos(br), -Math.sin(br)], e2b = [Math.sin(br), Math.cos(br)];
  let minDepth = Infinity, bestAxis = null;
  for (const [nx, nz] of [e1a, e2a, e1b, e2b]) {
    const pa = a.hx * Math.abs(nx * e1a[0] + nz * e1a[1]) + a.hz * Math.abs(nx * e2a[0] + nz * e2a[1]);
    const pb = b.hx * Math.abs(nx * e1b[0] + nz * e1b[1]) + b.hz * Math.abs(nx * e2b[0] + nz * e2b[1]);
    const d = Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz);
    const depth = pa + pb - d;
    if (depth <= 0) return null;
    if (depth < minDepth) { minDepth = depth; bestAxis = [nx, nz]; }
  }
  if (!bestAxis) return null;
  const [nx, nz] = bestAxis;
  const sign = ((b.x - a.x) * nx + (b.z - a.z) * nz) >= 0 ? 1 : -1;
  return { dx: sign * nx * minDepth, dz: sign * nz * minDepth, depth: minDepth };
}

const SEPARATION_MAX_ITER = 400;
const SEPARATION_GAP = 0.02;   // small epsilon to avoid touching

/**
 * Deterministic building-separation pass. Iterates until all interpenetrating
 * pairs are resolved or the iteration cap is reached. Moves buildings along
 * the minimum translation vector, respecting railway, water, arena and board.
 * Prefers moving the smaller building. Returns the displaced footprints list,
 * whether the pass converged (all overlaps resolved) and how many pairs remain.
 * @param {Array<{x:number, z:number, hx:number, hz:number, deg:number}>} footprints
 * @returns {{converged: boolean, remaining: number, items: Array<{x:number, z:number, hx:number, hz:number, deg:number}>}}
 */
function separateBuildings(footprints) {
  const items = footprints.map((fp) => ({ ...fp }));
  for (let iter = 0; iter < SEPARATION_MAX_ITER; iter++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const mtv = obbMTV(items[i], items[j]);
        if (!mtv) continue;
        // Push both apart along the MTV axis by half the penetration depth
        // plus the gap. Moving both keeps the pair centre roughly in place,
        // which is gentler on the hand-authored layout than shoving one
        // building a whole depth away.
        const areaA = items[i].hx * items[i].hz;
        const areaB = items[j].hx * items[j].hz;
        // Weight the smaller building to move more (lighter object).
        const wA = areaB / (areaA + areaB);
        const wB = areaA / (areaA + areaB);
        const push = mtv.depth + SEPARATION_GAP;
        const nx = items[i].x - mtv.dx * wA * (push / mtv.depth);
        const nz = items[i].z - mtv.dz * wA * (push / mtv.depth);
        const bx = items[j].x + mtv.dx * wB * (push / mtv.depth);
        const bz = items[j].z + mtv.dz * wB * (push / mtv.depth);
        // Constraint: railway, water, worm pit, board. If the move for the
        // lighter building is illegal, fall back to moving the other one.
        let okA = !corridorBlocked(nx, nz, Math.max(items[i].hx, items[i].hz))
          && !waterBlocked(nx, nz) && !inWormPit(nx, nz);
        let okB = !corridorBlocked(bx, bz, Math.max(items[j].hx, items[j].hz))
          && !waterBlocked(bx, bz) && !inWormPit(bx, bz);
        if (!okA && okB) {
          // Move only b the full distance.
          items[j].x = bx; items[j].z = bz;
          moved = true;
          continue;
        }
        if (okA && okB) {
          items[i].x = nx; items[i].z = nz;
          items[j].x = bx; items[j].z = bz;
          moved = true;
          continue;
        }
        if (okA) {
          items[i].x = nx; items[i].z = nz;
          moved = true;
          continue;
        }
        // Both candidate moves hit the railway, the pond, the worm arena or the
        // board edge. Back off: try the same separation with progressively
        // smaller steps so a partially blocked push can still make ground.
        let placed = false;
        for (const frac of [0.5, 0.25, 0.125]) {
          const fx = items[i].x - mtv.dx * wA * (push / mtv.depth) * frac;
          const fz = items[i].z - mtv.dz * wA * (push / mtv.depth) * frac;
          const gx = items[j].x + mtv.dx * wB * (push / mtv.depth) * frac;
          const gz = items[j].z + mtv.dz * wB * (push / mtv.depth) * frac;
          const okAf = !corridorBlocked(fx, fz, Math.max(items[i].hx, items[i].hz))
            && !waterBlocked(fx, fz) && !inWormPit(fx, fz);
          const okBf = !corridorBlocked(gx, gz, Math.max(items[j].hx, items[j].hz))
            && !waterBlocked(gx, gz) && !inWormPit(gx, gz);
          if (okAf && okBf) {
            items[i].x = fx; items[i].z = fz;
            items[j].x = gx; items[j].z = gz;
            moved = true; placed = true; break;
          }
          if (okAf) {
            items[i].x = fx; items[i].z = fz;
            moved = true; placed = true; break;
          }
          if (okBf) {
            items[j].x = gx; items[j].z = gz;
            moved = true; placed = true; break;
          }
        }
        if (placed) continue;
        // Neither full nor backed-off move is legal: leave this pair; it will be reported.
      }
    }
    if (!moved) break;
  }
  // Final check: how many pairs still overlap?
  let remaining = 0;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (obbMTV(items[i], items[j])) remaining++;
    }
  }
  return { converged: remaining === 0, remaining, items };
}

/**
 * The skating pond is not a footpath. It is not a building either, so it
 * never appeared in the footprint list — which let land-bound residents
 * stride straight across the ice. Skaters own it; walkers go around, and
 * give the edge a wide berth rather than shaving past it.
 */
const POND_BERTH = 0.45;

function waterBlocked(x, z, pad = POND_BERTH) {
  return Math.abs(x - POND.x) < POND.w / 2 + pad
    && Math.abs(z - POND.z) < POND.d / 2 + pad;
}

/**
 * Applies the separation displacement to the placement list. Matches each
 * footprint by its original (pre-separation) position and updates the
 * corresponding placement entry.
 * @param {XmasPlacement[]} placements the full placement list
 * @param {Array<{x:number, z:number, hx:number, hz:number, deg:number}>} separated the post-separation footprints
 */
function applySeparation(placements, separated) {
  if (separated.length === 0) return;
  const fp = footprintsFromPlacements(placements);
  if (fp.length !== separated.length) return;
  const posMap = new Map();
  for (let i = 0; i < fp.length; i++) {
    const orig = fp[i];
    const sep = separated[i];
    const key = `${orig.x}|${orig.z}`;
    posMap.set(key, { x: sep.x, z: sep.z });
  }
  for (let i = 0; i < placements.length; i++) {
    const [name, x, z, deg = 0, s = 1] = placements[i];
    if (!DOORFRONT[name]) continue;
    const key = `${x}|${z}`;
    if (posMap.has(key)) {
      const displaced = posMap.get(key);
      placements[i] = [name, displaced.x, displaced.z, deg, s];
    }
  }
}

// The worm's own arena. The square is where the worm plays, so it is not
// resident ground: the walk network wraps the village instead of filling
// the middle of it. Before this, 164 of 252 walk nodes sat inside the
// board and the whole crowd wandered through the worm's path.
// Half-extents are the playfield's own (22x16 cells); the margin keeps folk
// off the lip rather than merely off the tiles.
const PIT = { x: 10.5, z: 7.5, margin: 0.4 };
function inWormPit(x, z) {
  return Math.abs(x) <= PIT.x + PIT.margin && Math.abs(z) <= PIT.z + PIT.margin;
}

/**
 * Can a straight walking line reach from one point to the other without
 * crossing a wall, the railway, the ice or the worm's arena? Sampled
 * rather than exact — a 0.2u step against a 0.22u walker is fine enough
 * to catch the narrow corridor bands without missing a thin obstacle.
 * @returns {boolean}
 */
function segmentWalkable(x0, z0, x1, z1, footprints) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const steps = Math.max(2, Math.ceil(len / 0.2));
  const probe = { x: 0, z: 0, hx: 0.22, hz: 0.22, deg: 0 };
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    probe.x = x0 + (x1 - x0) * t;
    probe.z = z0 + (z1 - z0) * t;
    if (corridorBlocked(probe.x, probe.z, 0.22) || waterBlocked(probe.x, probe.z)) return false;
    if (inWormPit(probe.x, probe.z)) return false;
    for (const fp of footprints) {
      if (obbOverlap(fp, probe)) return false;
    }
  }
  return true;
}

const LANE_DEFS = [
  [-13.4, -9.6, 13.4, -9.6],   // north walk
  [-13.4, 9.4, 13.4, 9.4],     // south walk
  [12.2, -7.4, 12.2, 7.4],     // east walk
  [-12.2, -7.4, -12.2, 7.4],   // west walk
  [-12.0, -11.2, 12.0, -11.2], // second rank, at the chalet frontage
];
const STALL_FRONTS = [[11.0, -5.6], [11.0, -0.2], [11.0, 5.2]];
const HAUNT_KINDS = ["stall", "pond", "station", "fir"];

/** @type {{nodes: any[], adj: any[], corridors: number[][], unrouted: any[]} | null} */
let networkCache = null;

/**
 * The village as a walking graph: nodes are door thresholds, market-walk
 * stops, stall fronts, the pond rim, the station deck and the great fir;
 * `adj[i]` lists the nodes reachable in a straight line from node i.
 *
 * Derived from the same tables the village is drawn from, so moving a
 * dwelling takes its front door — and therefore its residents' routes —
 * with it. Memoised: the graph is built once per process, not per frame.
 * @returns {{nodes: {x:number,z:number,kind:string}[], adj: number[][]}}
 */
function residentGraph() {
  if (networkCache) return networkCache;
  const footprints = buildingFootprints();
  const R = 0.22;
  const probe = { x: 0, z: 0, hx: R, hz: R, deg: 0 };
  const openAt = (x, z) => {
    if (corridorBlocked(x, z, R) || waterBlocked(x, z)) return false;
    if (inWormPit(x, z)) return false;
    probe.x = x; probe.z = z;
    for (const fp of footprints) if (obbOverlap(fp, probe)) return false;
    return true;
  };

  // The walk network has three layers, all validated against the same
  // openAt() ground truth, then fused by a proximity pass:
  //
  //   street — a nominal loop at the village street line. This is the layer
  //            that *defines* the walkway: the clearance pass keeps trees
  //            out of it and the candy-cane lining follows it.
  //   lane   — open ground inside the village, so a route can leave the
  //            street when the street alone cannot reach a door.
  //   door / haunt — the places worth walking to.
  //
  // The earlier single-lattice attempt shattered into 18 components once
  // the arena came out of the ground plane. The street loop plus the
  // fuse-and-keep-largest pass below is what stops that recurring.
  const nodes = [];
  const adj = [];
  const add = (x, z, kind) => { nodes.push({ x, z, kind }); adj.push([]); return nodes.length - 1; };
  const link = (a, b) => {
    if (a === b || a < 0 || b < 0) return;
    if (!adj[a].includes(b)) { adj[a].push(b); adj[b].push(a); }
  };

  const STREET = [
    { axis: "z", at: -9.0, from: -15, to: 15 },    // north walk, chalet frontage
    { axis: "z", at: 9.0, from: -15, to: 15 },     // south walk, near bank
    { axis: "x", at: -11.0, from: -15, to: 15 },   // west walk
    { axis: "x", at: 11.0, from: -15, to: 15 },    // east walk (gaps: market stalls)
  ];
  const STREET_STEP = 1.4;
  // Centre first, then alternating sides: the nominal line cuts through stall
  // corners and building edges, so the street slides across its own width
  // until it finds ground rather than being deleted by an obstacle.
  const NUDGE = [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6];
  for (const leg of STREET) {
    for (let a = leg.from; a <= leg.to + 1e-6; a += STREET_STEP) {
      for (const d of NUDGE) {
        const x = leg.axis === "z" ? a : leg.at + d;
        const z = leg.axis === "z" ? leg.at + d : a;
        if (openAt(x, z)) { add(x, z, "street"); break; }
      }
    }
  }

  const LATTICE_STEP = 1.4, LATTICE_LIM = 17.0;
  for (let gx = -LATTICE_LIM; gx <= LATTICE_LIM + 1e-6; gx += LATTICE_STEP) {
    for (let gz = -LATTICE_LIM; gz <= LATTICE_LIM + 1e-6; gz += LATTICE_STEP) {
      if (openAt(gx, gz)) add(gx, gz, "lane");
    }
  }

  const MAX_EDGE = 2.2;

  // A stub on open ground is not yet a route. Lay a footpath from each stub
  // toward the nearest existing node so outlying dwellings reach the street
  // instead of sitting on an island the keep-largest pass would prune away.
  const layFootpath = (fx, fz, kind, skip) => {
    let target = -1, bestD = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      if (i === skip) continue;
      const d = Math.hypot(nodes[i].x - fx, nodes[i].z - fz);
      if (d < bestD) { bestD = d; target = i; }
    }
    if (target < 0) return;
    const base = Math.atan2(nodes[target].z - fz, nodes[target].x - fx);
    // Direct line first, then a fan. A two-centimetre clip against a
    // neighbour's corner should cost a gentle curve, not the whole route.
    for (const off of [0, 0.3, -0.3, 0.6, -0.6, 0.95, -0.95]) {
      let px = fx, pz = fz, ok = true;
      for (let k = 0; k < 28; k++) {
        const dx = nodes[target].x - px, dz = nodes[target].z - pz;
        if (Math.hypot(dx, dz) <= MAX_EDGE) break;
        const straight = Math.atan2(dz, dx);
        const wobble = off * Math.max(0, 1 - k * 0.16);
        const a = straight + wobble;
        const nx = px + Math.cos(a) * 1.6, nz = pz + Math.sin(a) * 1.6;
        if (!openAt(nx, nz) || !segmentWalkable(px, pz, nx, nz, footprints)) { ok = false; break; }
        add(nx, nz, kind);
        px = nx; pz = nz;
      }
      if (ok) return;
    }
  };

  // Every dwelling gets a stub from its threshold outward. The stub is
  // walked in steps until it finds ground, so a neighbour abutting the
  // apron cannot strand the resident behind its own wall.
  const stubbed = [];
  for (const table of [PLAN, FILL]) {
    for (const [name, x, z, deg = 0, s = 1] of table) {
      if (!DOORFRONT[name]) continue;
      const a = doorApproach(name, x, z, deg, s);
      if (!a) continue;
      for (const d of [0.8, 1.5, 2.2, 3.0, 3.8]) {
        const px = a.doorX + a.outX * d, pz = a.doorZ + a.outZ * d;
        if (!openAt(px, pz)) continue;
        stubbed.push({ name, x, z, px, pz });
        let last = add(px, pz, "door");
        // Walk straight out from the threshold first — the one bearing that is
        // guaranteed clear of the building. A stub hugging the wall cannot
        // throw a straight rope to the street without clipping its own corner,
        // which is what left nine dwellings with a door and no route.
        for (let k = 0; k < 4; k++) {
          const nx = nodes[last].x + a.outX * 1.4, nz = nodes[last].z + a.outZ * 1.4;
          if (!openAt(nx, nz)) break;
          if (!segmentWalkable(nodes[last].x, nodes[last].z, nx, nz, footprints)) break;
          last = add(nx, nz, "path");
        }
        layFootpath(nodes[last].x, nodes[last].z, "path", last);
        break;
      }
    }
  }

  // Haunts: the stall fronts, the pond rim, the station deck and the great
  // fir. A haunt only counts where there is ground to stand on.
  const haunts = [];
  for (const [x, z] of STALL_FRONTS) haunts.push({ x, z, kind: "stall" });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    haunts.push({
      x: POND.x + Math.cos(a) * (POND.w / 2 + 0.7),
      z: POND.z + Math.sin(a) * (POND.d / 2 + 0.7),
      kind: "pond",
    });
  }
  haunts.push({ x: 11.4, z: 11.9, kind: "station" });
  haunts.push({ x: XMAS_ART.fir.x, z: XMAS_ART.fir.z + 2.4, kind: "fir" });
  for (const h of haunts) {
    if (!openAt(h.x, h.z)) continue;
    const hi = add(h.x, h.z, h.kind);
    layFootpath(h.x, h.z, "path", hi);
  }

  // Fuse. A spatial hash keeps this linear-ish: with cell == MAX_EDGE every
  // candidate pair is inside the 3x3 neighbourhood of one of the points.
  const buckets = new Map();
  const cellKey = (cx, cz) => cx * 4096 + cz;
  nodes.forEach((n, i) => {
    const k = cellKey(Math.floor(n.x / MAX_EDGE), Math.floor(n.z / MAX_EDGE));
    const b = buckets.get(k);
    if (b) b.push(i); else buckets.set(k, [i]);
  });
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const cx = Math.floor(n.x / MAX_EDGE), cz = Math.floor(n.z / MAX_EDGE);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = buckets.get(cellKey(cx + dx, cz + dz));
        if (!bucket) continue;
        for (const j of bucket) {
          if (j <= i) continue;
          if (Math.hypot(nodes[j].x - n.x, nodes[j].z - n.z) > MAX_EDGE) continue;
          if (segmentWalkable(n.x, n.z, nodes[j].x, nodes[j].z, footprints)) link(i, j);
        }
      }
    }
  }

  // Keep only the largest connected component. A resident parked on an
  // island would stand in one place forever, which reads as a bug rather
  // than as a villager pausing to look at the view.
  const seen = new Int32Array(nodes.length).fill(-1);
  let bestComp = -1, bestSize = 0, cid = 0;
  for (let start = 0; start < nodes.length; start++) {
    if (seen[start] !== -1) continue;
    const stack = [start];
    seen[start] = cid;
    let size = 0;
    while (stack.length) {
      const cur = stack.pop();
      size++;
      for (const nxt of adj[cur]) if (seen[nxt] === -1) { seen[nxt] = cid; stack.push(nxt); }
    }
    if (size > bestSize) { bestSize = size; bestComp = cid; }
    cid++;
  }
  const keep = [];
  for (let i = 0; i < nodes.length; i++) if (seen[i] === bestComp) keep.push(i);
  const remap = new Map();
  keep.forEach((old, ni) => remap.set(old, ni));

  networkCache = {
    nodes: keep.map((i) => nodes[i]),
    adj: keep.map((i) => adj[i].filter((j) => remap.has(j)).map((j) => remap.get(j))),
    corridors: [],
    unrouted: [],
  };
  // Every edge is a stretch of walkway. Exported so the clearance pass can
  // keep trees and clutter out of the street, and so the candy-cane lining
  // follows the routes people actually walk instead of a decorative guess.
  networkCache.corridors = [];
  for (let i = 0; i < networkCache.nodes.length; i++) {
    for (const j of networkCache.adj[i]) {
      if (j <= i) continue;
      networkCache.corridors.push([
        networkCache.nodes[i].x, networkCache.nodes[i].z,
        networkCache.nodes[j].x, networkCache.nodes[j].z,
      ]);
    }
  }
  // Which dwellings ended up with a threshold but no route to the street.
  // A door off the network means nobody ever comes out of that house, which
  // is the same visual defect as a blocked entrance.
  const keptDoors = networkCache.nodes.filter((n) => n.kind === "door");
  networkCache.unrouted = stubbed.filter(
    (s) => !keptDoors.some((d) => Math.abs(d.x - s.px) < 1e-6 && Math.abs(d.z - s.pz) < 1e-6),
  );
  return networkCache;
}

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
  /** @type {XmasPlacement[]} */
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
  [5.2, -18.4, 1.05], [11.47, -17.82, 1.25], [20.89, -17.17, 1.15], [24.5, -10.6, 1.0],
  [24.5, -2.0, 1.2], [-21.0, -3.6, 1.1], [-20.6, 3.2, 1.3], [19.6, 6.6, 1.05],
];

// ---- Art contract ------------------------------------------------------
// Frozen summary of the composition so tests (and M2/M3) can reason about the
// village without re-reading the tables.

/** @returns {XmasPlacement[]} */
function pathPlacements() {
  return [
    ...pathRun(-13.0, -11.6, -29.5, -22.0, 2.2),   // square -> workshop front
    ...pathRun(-11.0, 11.8, -35.0, 30.0, 2.2),     // south bank -> south croft
    ...pathRun(11.0, 12.2, 15.4, 16.4, 2.2),       // station approach
    ...pathRun(12.0, -11.0, 33.0, -34.0, 2.2),     // east side -> north-east croft
  ];
}

// Where the running line goes under the foothill ridge: one portal each side.
/** @returns {XmasPlacement[]} */
function portalPlacements() {
  /** @type {XmasPlacement[]} */
  const out = [];
  const band = RANGE_BANDS[0];
  const half = Math.sqrt(Math.max(band.r * band.r - TRACK.v.x * TRACK.v.x, 0));
  for (const sign of [-1, 1]) out.push(["portal", TRACK.v.x, sign * half, 0, 1.15]);
  return out;
}

/** @returns {XmasPlacement[]} */
// Conifer coordinates solved offline against the module's own oracles
// (blocksDoorFront, inTrainCorridor) plus each house's VISUAL silhouette —
// footprint inflated by ROOF_OVERHANG, which is what the canopy actually
// reads against. 85 firs overlapped a house silhouette; all 85 moved clear
// with none unfixable and a worst-case shift of 5.06u, so the grove keeps
// its authored shape. Buildings are deliberately NOT relocated here: door
// aprons are derived from the authored tables, so moving a building would
// strand its apron. Ordinals are stable because the generators are
// deterministic and this table covers the conifer list exactly, in order.
const SOLVED_TREES = [
  [0, -12.4],
  [-0.6, -12.2],
  [2.68632162097415, -10.6903470862094],
  [-14.52, -26.4625],
  [12.92, -7.1437500000000025],
  [-23.653278688524594, -9.111065573770496],
  [25.443050601121378, 6.771667826384107],
  [-13.98, -6.07],
  [-14, -2.4],
  [-13.6, 1.6],
  [-23.420072065423046, 3.9784944007279788],
  [-13.2, 6.6],
  [-24.54, -17.36],
  [-22.79926570544778, 16.66521100111632],
  [-15.69, 10.7],
  [-10.697030948095273, 13.51049737280529],
  [2.3587354882123988, 14.779371787228378],
  [6.17, 13.42],
  [19.8, 13.4],
  [-23.203307622773487, -7.005512704622465],
  [-22.400000000000002, 5.258750000000001],
  [-18.6, 18.14],
  [-10.36, 14],
  [-22.60687902331805, 15.969479786056882],
  [-0.09225037806917413, -26.50774962193082],
  [-2.4749999999999996, -12.799999999999999],
  [-9.6, 14.200000000000001],
  [-22.215, 16.799999999999997],
  [-12.20346479174989, 21.40202112852077],
  [-0.9, -17.11],
  [-3.2835613038984115, -26.549316088304764],
  [-10.21304295946942, -8.57391408106122],
  [0.29, -17.29],
  [-1.6, -16.6],
  [-1.7231477990022528, 21.862034593015764],
  [-6.33, -26.2],
  [1.2054339212050413, -17.415590413939334],
  [-16.81690223633457, 19.09875882647039],
  [7.229675275030728, 21.949309607436685],
  [20.071887879269898, -26.506253679791424],
  [2.1265574834659713, -16.818511930708013],
  [5.551654631339398, 22.133420368165318],
  [7.5838959333662395, 22.30194013664126],
  [10.4, -26.485],
  [11.4, 11.6],
  [11.6, 13.6],
  [13.4, -6.3999999999999995],
  [13.4, 17.2],
  [20.599999999999998, 11],
  [-51.54, 5.11],
  [-47.56, -18.13],
  [-47.44608848167255, -7.580198565399956],
  [-48.900000000000006, -4.9],
  [-47.1, -1.2],
  [-48, 16.3],
  [-44.300000000000004, -0.8999999999999999],
  [-43.400000000000006, 15.7],
  [-39.7, -13.2],
  [-39.1, -8.9],
  [-39.7, 24],
  [-42.83440873266845, 31.581551859482595],
  [-36.900000000000006, -12.6],
  [-35.1, 3.0999999999999996],
  [-36.3, 23.85],
  [-38.82, 24.39],
  [-32.300000000000004, -2.8],
  [-32.300000000000004, -0.8999999999999999],
  [-32, 12],
  [-30.02, 27.7],
  [-28.69803542327063, 31.508335449723717],
  [-31.7, 39.4],
  [-27.099999999999998, 0.9000000000000001],
  [-27.7, 34.8],
  [-24.36, -46.09],
  [-1.4459297084195057, -11.425291293218216],
  [-12.041805555555555, -4.35125],
  [-26.16, -2.55],
  [-23.099999999999998, 27.7],
  [-19.4, 19.7],
  [-19.4, 23.1],
  [-20, 28],
  [-20.3, 37.199999999999996],
  [-20.9, 42.8],
  [-17.82642738215732, 21.924386159195397],
  [-15.19, -49.16],
  [-15.066522977992461, -41.26457175045454],
  [-13.819049943097587, -39.071494622401225],
  [-12.299999999999999, -31.4],
  [-11.399999999999999, -27.26625],
  [-12.983021005201374, 21.548934431679545],
  [-11.399999999999999, 24.6],
  [-11.399999999999999, 28.900000000000002],
  [-10.799999999999999, 31.7],
  [-13.2, 35.099999999999994],
  [-11.7, 39.099999999999994],
  [-11.399999999999999, 47.699999999999996],
  [-9.2, -28.9],
  [-7.7, 37.199999999999996],
  [-6.8, 48.9],
  [-2.8, -32.300000000000004],
  [-4, 35.4],
  [-2.8, 43.4],
  [0.9000000000000001, -47.1],
  [-0.30000000000000004, -34.800000000000004],
  [0.5999999999999999, 24.900000000000002],
  [-0.30000000000000004, 27.7],
  [-1.2, 34.8],
  [-0.30000000000000004, 38.8],
  [0.5999999999999999, 48.3],
  [2.8, -51.1],
  [4.18, -29.22],
  [4.3, 23.7],
  [4.3, 33.199999999999996],
  [5.81, -26.56],
  [8.9, 28.3],
  [7.1000000000000005, 32.599999999999994],
  [28.74, -21.59],
  [27.1, 11.100000000000001],
  [28.3, 15.100000000000001],
  [28.900000000000002, 20.6],
  [29.2, 23.7],
  [32.599999999999994, -28.3],
  [30.8, -16.9],
  [32.08772177706, -12.780567186948257],
  [31.400000000000002, -9.2],
  [32.599999999999994, 9.200000000000001],
  [33.199999999999996, 17.2],
  [31.7, 24.6],
  [33.199999999999996, 28.900000000000002],
  [40.26, -34.77],
  [34.8, -16.9],
  [36.599999999999994, -7.1000000000000005],
  [35.4, -2.8],
  [35.699999999999996, 3.7],
  [36, 34.8],
  [41.199999999999996, -24.9],
  [41.199999999999996, -16.9],
  [40, 8.3],
  [39.4, 12],
  [37.82, 31.62],
  [42.58530300632825, -3.6200033227430732],
  [43.699999999999996, 0],
  [44.599999999999994, 2.8],
  [44, 9.200000000000001],
  [48, -15.7],
  [48.64446655654357, -12.410346475539189],
  [49.199999999999996, -0.6],
  [48, 7.7],
  [52.599999999999994, -4],
  [51.099999999999994, 3.7],
  [-18, -24.52],
  [-2.6495281434148836, -13.387088436025314],
  [-8.4, -26.044999999999998],
  [-1.4266112489716871, -17.56627493073112],
  [4.125129186956044, -10.751896761392526],
  [11.47, -7.3937500000000025],
  [13.89629342647389, -4.37970779796577],
  [26.17170741554021, -8.69451361050333],
  [25.62, -2],
  [-22.91631025671732, -7.432620513434639],
  [-22.664605836539746, 3.974227188702403],
  [19.414447097570534, 7.042472305793347],
];

/** Same predicate the solver used to select conifers — must match or ordinals drift. */
const SOLVED_TREE_RE = /^(fir|pine|spruce|tree)/i;

/**
 * Rewrite conifer placements to their solved coordinates.
 * @param {XmasPlacement[]} placements
 */
function applySolvedTreeLayout(placements) {
  let ti = 0;
  for (let i = 0; i < placements.length; i++) {
    const [name, x, z, deg = 0, s = 1] = placements[i];
    if (!SOLVED_TREE_RE.test(name)) continue;
    if (ti >= SOLVED_TREES.length) throw new Error("SOLVED_TREES shorter than the conifer list");
    const [nx, nz] = SOLVED_TREES[ti++];
    placements[i] = [name, nx, nz, deg, s];
  }
  if (ti !== SOLVED_TREES.length) {
    throw new Error(`SOLVED_TREES has ${SOLVED_TREES.length - ti} unused entries`);
  }
}

function allPlacements() {
  if (placementCache) return placementCache;
  // Stage 1: build the placement list from all sources.
  const placements = PLAN.concat(
    FILL,
    rangePlacements(),
    crowdPlacements(),
    grovePlacements(),
    countryPlacements(),
    /** @type {XmasPlacement[]} */ (CROFT_TABLE),
    workshopYard(),
    pathPlacements(),
    portalPlacements(),
    sleeperPlacements(),
    RIDGE.map(([x, z, s]) => /** @type {XmasPlacement} */(["firFar", x, z, 0, s])),
  );
  // Stage 2: separate interpenetrating buildings (deterministic MTV pass).
  const fp = footprintsFromPlacements(placements);
  const sep = separateBuildings(fp);
  // Stage 3: apply displacement to the placements.
  applySeparation(placements, sep.items);
  // Stage 4: keep trees clear of buildings (visual extents + clearance).
  const postSep = footprintsFromPlacements(placements);
  applyBuildingClearance(placements, postSep);
  // Stage 5: conifers to their jointly-solved coordinates. Runs last so it is
  // the final word on tree placement; the clearance pass above only guarantees
  // a minimum gap, whereas these positions were solved directly against each
  // house's visual silhouette plus the door-apron and railway oracles.
  applySolvedTreeLayout(placements);
  // Invalidate the resident walking network so it rebuilds with the new positions.
  networkCache = null;
  placementCache = placements;
  return placementCache;
}

/**
 * Builds the building footprint list from a placement table without recursing
 * into allPlacements(). Used during the separation pass to avoid circular calls.
 * @param {XmasPlacement[]} placements
 * @returns {Array<{x:number, z:number, hx:number, hz:number, deg:number}>}
 */
function footprintsFromPlacements(placements) {
  const out = [];
  for (const [name, x, z, deg = 0, s = 1] of placements) {
    if (!DOORFRONT[name]) continue;
    const h = propHalf(name);
    if (!h) continue;
    out.push({ x, z, hx: h.hx * s, hz: h.hz * s, deg });
  }
  return out;
}

// Conifer grove: a deterministic fill of the outer band so no patch of apron
// reads as bare snow. Fixed strides and a fixed hash of the cell index pick the
// size, so the grove is byte-identical across runs and generations.
function grovePlacements() {
  /** @type {XmasPlacement[]} */
  const out = [];
  for (let x = -22; x <= 22; x += 3) {
    for (let z = -22; z <= 22; z += 3) {
      const r = Math.hypot(x, z);
      if (r < 15.5 || r > 23.5) continue;
      // A deterministic pseudo-random skip keeps the edge irregular.
      const h = ((x * 73856093) ^ (z * 19349663)) >>> 0;
      if (h % 100 < 45) continue;
      // A conifer tips out at ~3.5 units at s=1. The grove is capped at
      // ~1.55 (≈5.4 units) so trees read as *taller than a chalet* rather
      // than as towers: at the old ceiling of 2.6 the firs stood ~9 units,
      // two-and-a-half times the houses, and the ring read as a wall that
      // swallowed the square instead of framing it.
      const s = 0.85 + ((h >>> 7) % 100) / 140;
      const px = x + ((h >>> 3) % 7) * 0.2 - 0.6;
      const pz = z + ((h >>> 11) % 7) * 0.2 - 0.6;
      // The railway right-of-way. The previous guard here was
      // `x > 14 && z > 8`, which only cleared the station approach quadrant
      // and left firs on the through line everywhere south of it — including
      // one at (16.6, 7.4) standing inside the locomotive.
      if (inTrainCorridor("fir", px, pz, 0, s)) continue;
      // ...and the same goes for somebody's front door. The grove ring runs
      // straight through the dwelling frontages on the south side.
      if (blocksDoorFront("fir", px, pz, 0, s)) continue;
      out.push(["fir", px, pz, 0, s]);
    }
  }
  return out;
}

// ---- The countryside between the village and the range -----------------
// Owner directive: the ring outside the village is not empty apron, it is
// settled valley. Sparse conifer stands, drifts, outlying crofts and the
// workshop fill r 23..53 so a zoomed-out frame reads as countryside rather
// than a white floor with a village dropped on it.
const COUNTRY = { inner: 23, outer: 53 };
const WORKSHOP = { x: -31, z: -27, deg: 22, s: 1.0 };

/** @returns {XmasPlacement[]} */
function countryPlacements() {
  /** @type {XmasPlacement[]} */
  const out = [];
  for (let x = -52; x <= 52; x += 4) {
    for (let z = -52; z <= 52; z += 4) {
      const r = Math.hypot(x, z);
      if (r < COUNTRY.inner || r > COUNTRY.outer) continue;
      // The railway corridor through the valley stays clear.
      if (Math.abs(x - TRACK.v.x) < 8) continue;
      const h = hash2(x * 5 + 3, z * 9 + 7);
      if (h % 100 < 56) continue;                       // sparse, not a plantation
      const px = x + ((h >>> 3) % 9) * 0.3 - 1.2;
      const pz = z + ((h >>> 7) % 9) * 0.3 - 1.2;
      // Keep the workshop and its yard to itself.
      if (Math.abs(px - WORKSHOP.x) < 15 && Math.abs(pz - WORKSHOP.z) < 13) continue;
      const pick = (h >>> 11) % 10;
      const kind = pick < 5 ? "firFar" : pick < 7 ? "fir" : pick < 9 ? "drift" : "footprints";
      const s = pick < 5 ? 1.6 + ((h >>> 15) % 100) / 45
        : pick < 7 ? 1.4 + ((h >>> 17) % 100) / 60
        : pick < 9 ? 1.2 + ((h >>> 21) % 100) / 60
        : 1;
      const rot = pick < 9 ? (h >>> 19) % 180 : (h >>> 23) % 360;
      // Nobody's front door is a tree pit. The outlying crofts are the worst
      // case for this — a croft placed by hand with a scattered fir standing
      // in its doorway reads as an abandoned farm.
      if (blocksDoorFront(kind, px, pz, rot, s)) continue;
      out.push([kind, px, pz, rot, s]);
    }
  }
  return out;
}

// Outlying holdings, composed by hand rather than scattered: each one reads
// as a farm that chose that patch of ground.
/** @type {XmasPlacement[]} */
const CROFT_TABLE = [
  ["croft", -44, 6, 14, 1.0],
  ["croft", -36, 32, -22, 1.0],
  ["croft", 34, -36, 196, 1.0],
  ["croft", 40, 24, -142, 1.0],
  ["croft", -8, -44, 6, 1.0],
  ["houseTall", -24, -40, 12, 1.05],
  ["houseTall", 22, 42, 180, 1.0],
  ["cottage", 46, -8, -96, 1.0],
  ["cottage", -48, -12, 92, 1.0],
];

// Workshop yard: freight, a fence line and the folk who work there.
function workshopYard() {
  /** @type {XmasPlacement[]} */
  const out = [["workshop", WORKSHOP.x, WORKSHOP.z, WORKSHOP.deg, WORKSHOP.s]];
  const ry = WORKSHOP.deg * Math.PI / 180;
  const fwd = [Math.sin(ry), Math.cos(ry)];          // +z of the hall
  const side = [Math.cos(ry), -Math.sin(ry)];
  const at = (f, s) => [WORKSHOP.x + fwd[0] * f + side[0] * s, WORKSHOP.z + fwd[1] * f + side[1] * s];
  /** @type {[number, number, string, number][]} */
  const freight = [
    [9, -4, "crateStack", 12], [9, 0, "crateStack", -18], [9, 4, "barrel", 0],
    [12, -2, "crateStack", 30], [12, 5, "barrel", 22], [7, 8, "crateStack", -8],
    [14, 2, "barrel", 40], [6, -9, "crateStack", 18],
  ];
  for (const [f, s, kind, rot] of freight) {
    const [x, z] = at(f, s);
    out.push([kind, x, z, WORKSHOP.deg + rot, 1.1]);
  }
  for (let i = -3; i <= 3; i++) {
    const [x, z] = at(16, i * 2.6);
    out.push(["fence", x, z, WORKSHOP.deg, 1]);
  }
  // Gingerbread crew working the yard.
  for (let i = 0; i < 7; i++) {
    const h = hash2(i * 13 + 5, 91);
    const [x, z] = at(7 + (h % 8), ((h >>> 4) % 14) - 7);
    out.push([CROWD_KINDS[h % CROWD_KINDS.length], x, z, (h >>> 8) % 360, 1.05]);
  }
  return out;
}

// Lays a packed-snow path between two points, with footprints alongside, so
// the countryside is visibly walked rather than merely present.
/** @returns {XmasPlacement[]} */
function pathRun(x0, z0, x1, z1, step) {
  /** @type {XmasPlacement[]} */
  const out = [];
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < step) return out;
  const n = Math.round(len / step);
  const yaw = Math.atan2(dx, dz) * 180 / Math.PI;
  const nx = -Math.sin(yaw * Math.PI / 180), nz = Math.cos(yaw * Math.PI / 180);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const px = x0 + dx * t, pz = z0 + dz * t;
    out.push(["pathTile", px, pz, yaw, 1]);
    // Footprints on both verges: the trail reads as used ground on either
    // side of the packed path, not just a strip of tile.
    if (i % 2 === 1) {
      out.push(["footprints", px + nx * 1.7, pz + nz * 1.7, yaw, 1]);
      out.push(["footprints2", px - nx * 1.7, pz - nz * 1.7, yaw + 180, 1]);
    }
  }
  return out;
}

function countPlan() {
  const c = {};
  for (const [name] of allPlacements()) c[name] = (c[name] || 0) + 1;
  return c;
}

const BUILDING_CLEARANCE = 1.2;
const BUILDING_SEARCH_STEP = 0.25;
const BUILDING_SEARCH_RADIUS = 26.0;
// The pass must cover every tree kind. Clearing only `fir` left the `firFar`
// ridge backdrop growing straight through village houses.
const TREE_KINDS = new Set(["fir", "firFar"]);

// Gap wanted between a tree's canopy edge and the house's visual edge.
const TREE_HOUSE_GAP = 0.5;

/**
 * Required distance from a tree's CENTRE to a building's footprint rect so the
 * rendered canopy clears the rendered roof silhouette. The old check used a flat
 * BUILDING_CLEARANCE from the tree's centre, which ignored both the tree's own
 * canopy radius and the roof overhang, so big firs visually grew straight
 * through houses while still "passing" clearance.
 * @param {string} name prop name
 * @param {number} s prop scale
 * @returns {number} required centre-to-footprint distance
 */
function treeClearance(name, s) {
  const h = propHalf(name);
  const canopy = h ? Math.max(h.hx, h.hz) * (s || 1) : 0.6;
  return canopy + ROOF_OVERHANG + TREE_HOUSE_GAP;
}

function distToBuilding(x, z, b) {
  const r = -((b.deg || 0) * Math.PI) / 180;
  const dx = x - b.x;
  const dz = z - b.z;
  const lx = dx * Math.cos(r) - dz * Math.sin(r);
  const lz = dx * Math.sin(r) + dz * Math.cos(r);
  const ex = Math.abs(lx) - b.hx;
  const ez = Math.abs(lz) - b.hz;
  if (ex > 0 && ez > 0) return Math.hypot(ex, ez);
  return Math.max(ex, ez);
}

function closestPointOnBuilding(x, z, b) {
  const r = ((b.deg || 0) * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const dx = x - b.x;
  const dz = z - b.z;
  const lx = dx * cos + dz * sin;
  const lz = -dx * sin + dz * cos;
  const cx = Math.max(-b.hx, Math.min(b.hx, lx));
  const cz = Math.max(-b.hz, Math.min(b.hz, lz));
  return { x: b.x + cx * cos - cz * sin, z: b.z + cx * sin + cz * cos };
}

// Apply the building-clearance pass exactly once, on first use of the cache.
function applyBuildingClearance(placements, buildings) {
  if (placements.__cleared) return placements;
  // One sweep is not enough: moving a fir can vacate a spot another one needs,
  // and a blocked fir may become movable once its neighbour shifts.
  for (let pass = 0; pass < 8; pass++) {
    if (clearOnce(placements, buildings) === 0) break;
  }
  Object.defineProperty(placements, '__cleared', { value: true, enumerable: false });
  return placements;
}

/** One sweep over every fir. Returns how many still violate clearance. */
function clearOnce(placements, buildings) {
  const taken = new Set();
  for (const [name, x, z] of placements) {
    if (TREE_KINDS.has(name)) taken.add(`${name}|${x}|${z}`);
  }

  for (let i = 0; i < placements.length; i++) {
    const [name, x, z, deg, s] = placements[i];
    if (!TREE_KINDS.has(name)) continue;
    const need = treeClearance(name, s);
    let worst = null;
    for (const b of buildings) {
      const d = distToBuilding(x, z, b);
      if (d >= need) continue;
      if (!worst || d < worst.d) worst = { b, d };
    }
    if (!worst) continue;

    const { b } = worst;
    const closest = closestPointOnBuilding(x, z, b);
    let dx = x - closest.x;
    let dz = z - closest.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      dx = x - b.x;
      dz = z - b.z;
      const centreLen = Math.hypot(dx, dz);
      if (centreLen < 1e-6) { dx = 1; dz = 0; }
      else { dx /= centreLen; dz /= centreLen; }
    } else { dx /= len; dz /= len; }

    let placed = null;
    // Try the outward direction from the building, then a full ring around the
    // building centre, then a ring around the fir's current position.
    const anchors = [
      { x: closest.x, z: closest.z },
      { x: b.x, z: b.z },
      { x, z },
    ];
    const angles = [Math.atan2(dz, dx)];
    for (let a = 0; a < 2 * Math.PI; a += Math.PI / 12) angles.push(a);
    for (const anchor of anchors) {
      for (const angle of angles) {
        const ax = Math.cos(angle);
        const az = Math.sin(angle);
        for (let r = need + BUILDING_SEARCH_STEP; r <= BUILDING_SEARCH_RADIUS + 1e-6; r += BUILDING_SEARCH_STEP) {
          const nx = anchor.x + ax * r;
          const nz = anchor.z + az * r;
          const key = `${name}|${nx}|${nz}`;
          if (taken.has(key)) continue;
          if (inTrainCorridor(name, nx, nz, deg || 0, s || 1)) continue;
          if (blocksDoorFront(name, nx, nz, deg || 0, s || 1)) continue;
          if (waterBlocked(nx, nz)) continue;
          if (waterBlocked(nx - 0.45, nz) || waterBlocked(nx + 0.45, nz) || waterBlocked(nx, nz - 0.45) || waterBlocked(nx, nz + 0.45)) continue;
          if (inWormPit(nx, nz)) continue;
          let clearsAll = true;
          for (const other of buildings) {
            const d = distToBuilding(nx, nz, other);
            if (d < need) { clearsAll = false; break; }
          }
          if (!clearsAll) continue;
          placed = { x: nx, z: nz };
          break;
        }
        if (placed) break;
      }
      if (placed) break;
    }

    if (placed) {
      placements[i][1] = placed.x;
      placements[i][2] = placed.z;
      taken.add(`${name}|${placed.x}|${placed.z}`);
    }
  }
  let still = 0;
  for (const [name, x, z, deg, s] of placements) {
    if (!TREE_KINDS.has(name)) continue;
    const need = treeClearance(name, s);
    for (const b of buildings) {
      if (distToBuilding(x, z, b) < need) { still++; break; }
    }
  }
  return still;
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
  reach: WORLD_REACH,
  apronReach: APRON_REACH,
  worldReach: WORLD_REACH,
  farSlab: Object.freeze({ ...FAR_PLAIN }),
  country: Object.freeze({ ...COUNTRY }),
  workshop: Object.freeze({ ...WORKSHOP }),
  horizon: Object.freeze({
    high: Object.freeze(horizonGaps(1)),
    foothills: Object.freeze(horizonGaps(0)),
  }),
  pond: Object.freeze({ ...POND }),
  track: Object.freeze({ v: Object.freeze({ ...TRACK.v }), h: Object.freeze({ ...TRACK.h }) }),
  corridor: TRAIN_CORRIDOR,
  station: stationArt(),
  fir: greatFirArt(),
  props: Object.freeze(Object.keys(PROPS).sort()),
  counts: Object.freeze(countPlan()),
});

// Props that ARE the railway, and flat ground decals that cannot obstruct it.
// A footpath crossing the rails at grade is normal village geography; a
// chalet eave or a fir canopy hanging over them is not.
const RAILWAY_OWN = new Set(["sleeper", "portal", "locomotive", "tender", "carriage"]);
const FLAT_DECAL = new Set(["pathTile", "footprints", "footprints2", "drift"]);
const FOLK_OWN = new Set(["gingerRed", "gingerGreen", "gingerGold", "gingerSanta",
  "gingerHolly", "skateRed", "skateGreen", "skateGold"]);
const BACKDROP = new Set(["mountain"]);

// ---- Building clearance (legacy probe) -----------------------------------
// `clearBuildings` below is a one-shot analysis probe (not wired into the
// placement pipeline); it reports what `applyBuildingClearance` would move.

function clearBuildings(instances) {
  const buildings = buildingFootprints();
  const moved = [];
  const fixed = [];
  const taken = new Set();
  for (const inst of instances) {
    if (inst.kind === 'fir') taken.add(`fir|${inst.x}|${inst.z}`);
  }

  for (const inst of instances) {
    if (inst.kind !== 'fir') continue;
    let worst = null;
    for (const b of buildings) {
      const d = distToBuilding(inst.x, inst.z, b);
      if (d >= BUILDING_CLEARANCE) continue;
      if (!worst || d < worst.d) worst = { b, d };
    }
    if (!worst) continue;

    const { b } = worst;
    const closest = closestPointOnBuilding(inst.x, inst.z, b);
    let dx = inst.x - closest.x;
    let dz = inst.z - closest.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      dx = inst.x - b.x;
      dz = inst.z - b.z;
      const centreLen = Math.hypot(dx, dz);
      if (centreLen < 1e-6) {
        dx = 1;
        dz = 0;
      } else {
        dx /= centreLen;
        dz /= centreLen;
      }
    } else {
      dx /= len;
      dz /= len;
    }

    let placed = null;
    for (let r = BUILDING_CLEARANCE + BUILDING_SEARCH_STEP; r <= BUILDING_SEARCH_RADIUS + 1e-6; r += BUILDING_SEARCH_STEP) {
      const nx = closest.x + dx * r;
      const nz = closest.z + dz * r;
      const key = `fir|${nx}|${nz}`;
      if (taken.has(key)) continue;
      if (corridorBlocked(nx, nz)) continue;
      if (waterBlocked(nx, nz)) continue;
      if (waterBlocked(nx - 0.45, nz) || waterBlocked(nx + 0.45, nz) || waterBlocked(nx, nz - 0.45) || waterBlocked(nx, nz + 0.45)) continue;
      if (inWormPit(nx, nz)) continue;
      if (distToBuilding(nx, nz, b) < BUILDING_CLEARANCE) continue;
      let overlaps = false;
      for (const other of buildings) {
        if (other === b) continue;
        if (distToBuilding(nx, nz, other) < 0.35) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;
      placed = { x: nx, z: nz };
      break;
    }

    if (placed) {
      moved.push({ kind: inst.kind, from: { x: inst.x, z: inst.z }, to: placed, dist: worst.d });
      inst.x = placed.x;
      inst.z = placed.z;
      taken.add(`fir|${inst.x}|${inst.z}`);
    } else {
      fixed.push({ kind: inst.kind, x: inst.x, z: inst.z, dist: worst.d });
    }
  }
  return { moved, fixed };
}

/**
 * Report every tree or yard-clutter prop standing in a dwelling's door
 * apron. Empty means every front door in the village can be walked out of.
 *
 * This exists because the village was authored with no notion of a frontage:
 * 48 trees and 21 clutter props sat in doorways across 27 of 31 dwellings,
 * which reads as houses nobody can leave. Exempt by design — buildings
 * (houses abutting is village geography), gingerbread folk (a figure at a
 * door reads as somebody leaving, not an obstruction), flat decals (a
 * footpath crossing a frontage is the point) and the mountain backdrop.
 * @returns {{name: string, x: number, z: number}[]}
 */
export function doorFrontageViolations() {
  const out = [];
  for (const [name, x, z, deg, s] of allPlacements()) {
    if (DOORFRONT[name] || FOLK_OWN.has(name) || FLAT_DECAL.has(name) || BACKDROP.has(name)) continue;
    if (blocksDoorFront(name, x, z, deg || 0, s || 1)) out.push({ name, x, z });
  }
  return out;
}

/**
 * One seam for the resident rig: the walking graph plus the roster of folk
 * to put on it and the pond they skate on. Exported together so the rig
 * never re-derives village layout and cannot drift from what is drawn.
 *
 * Positions in `walkers` are deliberately dropped — where a resident
 * stands comes from the graph, not from the old static crowd layout. Only
 * the variant and the scale carry over, so the crowd's mix of gingerbread
 * types and heights is preserved.
 * @returns {{graph: {nodes: {x:number,z:number,kind:string}[], adj: number[][]},
 *   walkers: {kind: string, s: number}[], skaters: {s: number}[],
 *   pond: {x: number, z: number, w: number, d: number}}}
 */
export function residentRoster() {
  return {
    graph: residentGraph(),
    walkers: crowdPlacements().map(([kind, , , , s]) => ({ kind, s: s || 1 })),
    skaters: FILL.filter(([n]) => n === "skateRed").map(([, , , , s]) => ({ s: s || 1 })),
    pond: { x: POND.x, z: POND.z, w: POND.w, d: POND.d },
  };
}

export { residentGraph, PROPS, buildingFootprints, corridorBlocked, waterBlocked, allPlacements, keepClearSegments, TRAIN, inTrainCorridor, blocksDoorFront, doorFrontage, obbOverlap };

/**
 * Report every solid prop whose rotated, scaled footprint reaches into the
 * railway right-of-way. Empty means the train has a clear corridor.
 *
 * This exists because the village was authored before the through line was
 * added: six hand-placed props and three generated firs sat over the rails,
 * one fir growing straight through the locomotive at (16.6, 7.4). Asserted
 * here so a future placement pass cannot put the train back underwater.
 * @returns {{name: string, x: number, z: number}[]}
 */
export function trainCorridorViolations() {
  const out = [];
  for (const [name, x, z, deg, s] of allPlacements()) {
    if (RAILWAY_OWN.has(name) || FLAT_DECAL.has(name)) continue;
    if (inTrainCorridor(name, x, z, deg || 0, s || 1)) out.push({ name, x, z });
  }
  return out;
}

/**
 * Sample the ground annulus and report points that no slab covers. Empty
 * means the ground plane is continuous.
 *
 * This exists because culling far slabs by CENTRE radius left 1764
 * uncovered points across r30..112, which rendered as uniformly black
 * cells at the frame edges — a hole in the world, not sky. The contract is
 * asserted here so it cannot come back.
 * @param {number} step sampling stride in world units
 * @returns {[number, number][]}
 */
export function groundCoverageGaps(step = 4) {
  const slabs = groundSlabs();
  /** @type {[number, number][]} */
  const gaps = [];
  for (let x = -WORLD_REACH; x <= WORLD_REACH; x += step) {
    for (let z = -WORLD_REACH; z <= WORLD_REACH; z += step) {
      const r = Math.hypot(x, z);
      if (r < 30 || r > WORLD_REACH) continue;
      let covered = false;
      for (const s of slabs) {
        if (Math.abs(x - s.x) <= s.size / 2 && Math.abs(z - s.z) <= s.size / 2) {
          covered = true;
          break;
        }
      }
      if (!covered) gaps.push([x, z]);
    }
  }
  return gaps;
}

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
    // Gingerbread folk are drawn by rigs/christmas-folk.js so they can
    // walk the village. Baking them here would leave a static copy standing
    // under every moving resident.
    if (FOLK_OWN.has(name)) continue;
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
