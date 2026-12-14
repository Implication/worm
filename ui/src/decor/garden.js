// Zen-garden arena decor (worm#55) — dense, high-detail voxel Japanese estate
// compound (yashiki) with 4-sided perimeter walls, 4 clear security/entrance
// gates (N/S/E/W), two-story main residence + east/west wings, 5-tier pagoda,
// sweeping koi pond with detailed voxel flora, and lush multi-voxel sakura,
// kaede maple, niwaki pine, bamboo, and undergrowth.
//
// Populates ctx.gardenAnchors so rigs/garden.js animates swimming koi,
// circular rain ripples, hopping frogs, darting dragonflies, soaring birds,
// strolling estate visitors, swaying bamboo, lantern flames, snow caps,
// sakura petals, and twilight fireflies completely independently of the worm.
//
// worm#183 (J1): the Great Cedar is separate pure-module scenery art
// (decor/garden-cedar.js) drawn as two instanced batches; it never touches
// the anchor pools the kit rigs read, and J2 (worm#186) builds the shrine
// into its exported `gardenCedar` seam.
import { buildGreatCedar } from "./garden-cedar.js";
// worm#186 (J2): the timber works (stair, crossing, veranda, sanctuary) fit
// into the cedar's real living forks via the gardenCedar bearing seam above.
import { buildGardenWorks } from "./garden-works.js";

const VERM = "#d94336";        // shrine vermillion
const TILE = "#222830";        // dark kawara slate roof tile
const TILE_L = "#2f3742";      // upper roof tier highlight
const RIDGE = "#161b22";       // dark roof ridge beam
const PLASTER = "#ddd5c0";     // traditional shikkui ivory plaster
const CEDAR = "#7c4e2d";       // warm cedar wood (engawa / bridge deck)
const CEDAR_M = "#5f3b22";     // medium timber
const CEDAR_D = "#422a19";     // dark timber framing / tree bark
const STONE = "#76827a";       // weathered garden granite
const STONE_D = "#4f5953";     // shaded stone
const STONE_L = "#939e96";     // lit river stone
const MOSS = "#345b3b";        // deep garden moss
const MOSS_L = "#46754e";      // sunlit moss
const FERN = "#538a57";        // fern frond green
const PINE_D = "#234f2f";      // niwaki pine dark
const PINE = "#2f6b3f";        // niwaki pine mid
const PINE_L = "#438752";      // niwaki pine highlight
const SAND = "#cdc5b0";        // karesansui raked sand
const GROOVE = "#aea58f";      // rake groove shadow
const PINK = "#f9a8d4";        // sakura blossom
const PINK_L = "#fbcfe8";      // sakura highlight
const PINK_D = "#ec7cb3";      // sakura deep pink
const PINK_W = "#fce7f3";      // sakura pale crown
const MAPLE = "#d93829";       // kaede red maple
const MAPLE_L = "#e86a2c";     // kaede orange highlight
const MAPLE_D = "#a8241b";     // kaede deep crimson
const MAPLE_G = "#f59e0b";     // kaede gold tip
const WATER = "#0e2433";       // deep koi pond navy-jade
const WATER_G = "#163547";     // subtle pond glow
const SHOJI = "#ffd891";       // warm lit shoji paper screens
const CHOCHIN = "#ff9d3c";     // warm hanging paper lantern
const AMBER = "#fbbf24";       // lantern flame
const GOLD = "#f5c542";        // pagoda sorin & bridge giboshi
const PAD = "#377544";         // lily pad green
const PAD_D = "#2a5e35";       // lily pad notch shadow
const REED = "#4d7c4f";        // pond reed green

export function build(ctx) {
  const { db, gardenAnchors } = ctx;
  const G = -0.5;   // arena ground top

  const addWater = (x, z, gy) => {
    if (!gardenAnchors || gardenAnchors.waters.n >= gardenAnchors.waters.length) return;
    const a = gardenAnchors.waters[gardenAnchors.waters.n++];
    a.x = x; a.z = z; a.gy = gy;
  };
  const addLantern = (x, z, fy, capY, phase) => {
    if (!gardenAnchors || gardenAnchors.lanterns.n >= gardenAnchors.lanterns.length) return;
    const a = gardenAnchors.lanterns[gardenAnchors.lanterns.n++];
    a.x = x; a.z = z; a.gy = G; a.fx = x; a.fy = fy; a.fz = z; a.capY = capY; a.phase = phase;
  };
  const addTree = (x, z, h, kind) => {
    if (!gardenAnchors || gardenAnchors.trees.n >= gardenAnchors.trees.length) return;
    const a = gardenAnchors.trees[gardenAnchors.trees.n++];
    a.x = x; a.z = z; a.gy = G; a.h = h; a.kind = kind;
  };

  // ---- 1. Grand Two-Story Japanese Estate Mansion (North Yashiki) ---------
  {
    const hx = -0.5, hz = -14.2;
    // Dressed stone ishigaki foundation + corner quoins
    db(hx, G, hz, 14.6, 0.52, 5.8, STONE_D);
    for (const sx of [-7.3, 7.3]) {
      for (const sz of [-2.9, 2.9]) db(hx + sx, G, hz + sz, 0.55, 0.56, 0.55, STONE);
    }
    // Wide cedar engawa wraparound veranda + deck railing + entrance steps
    db(hx, G + 0.52, hz + 0.65, 15.6, 0.18, 7.1, CEDAR);
    db(hx, G + 0.70, hz + 4.10, 15.6, 0.08, 0.12, CEDAR_D); // veranda edge beam
    for (let rx = -7.2; rx <= 7.21; rx += 1.8) {
      if (Math.abs(rx) < 1.6) continue;                     // leave front stair opening
      db(hx + rx, G + 0.70, hz + 4.05, 0.10, 0.55, 0.10, CEDAR_M);
    }
    db(hx - 4.5, G + 1.22, hz + 4.05, 5.8, 0.08, 0.10, CEDAR_M);
    db(hx + 4.5, G + 1.22, hz + 4.05, 5.8, 0.08, 0.10, CEDAR_M);
    // Grand stepped stone front porch stairs
    db(hx, G, hz + 4.55, 3.2, 0.24, 0.85, STONE);
    db(hx, G + 0.24, hz + 4.15, 2.9, 0.28, 0.60, STONE_L);

    // Ground floor main hall: plaster walls + warm glowing shoji sliding doors
    const w1Y = G + 0.70, w1H = 2.45;
    db(hx, w1Y, hz, 13.4, w1H, 4.8, PLASTER);
    db(hx, w1Y + 0.12, hz + 2.42, 11.8, w1H - 0.30, 0.08, SHOJI, SHOJI, 0.88);
    db(hx - 6.72, w1Y + 0.30, hz, 0.08, 1.75, 3.2, SHOJI, SHOJI, 0.78);
    db(hx + 6.72, w1Y + 0.30, hz, 0.08, 1.75, 3.2, SHOJI, SHOJI, 0.78);
    // Fine dark cedar timber columns & shoji kumiko lattice rails
    for (let px = -6.6; px <= 6.61; px += 1.65) {
      db(hx + px, w1Y, hz + 2.46, 0.16, w1H, 0.18, CEDAR_D);
    }
    db(hx, w1Y + w1H - 0.18, hz + 2.46, 13.6, 0.18, 0.22, CEDAR_D);
    db(hx, w1Y + 0.85, hz + 2.46, 12.0, 0.07, 0.12, CEDAR_D);
    db(hx, w1Y + 1.55, hz + 2.46, 12.0, 0.06, 0.10, CEDAR_D);
    // Projecting front entrance portico (karahafu porch) + hanging chochin lanterns
    db(hx - 1.55, w1Y, hz + 3.85, 0.20, w1H + 0.1, 0.20, CEDAR_D);
    db(hx + 1.55, w1Y, hz + 3.85, 0.20, w1H + 0.1, 0.20, CEDAR_D);
    db(hx, w1Y + w1H + 0.05, hz + 3.35, 3.9, 0.22, 1.8, TILE);
    db(hx, w1Y + w1H + 0.27, hz + 3.25, 3.1, 0.20, 1.3, TILE_L);
    db(hx - 1.25, w1Y + w1H - 0.55, hz + 3.85, 0.24, 0.36, 0.24, CHOCHIN, CHOCHIN, 1.1);
    db(hx + 1.25, w1Y + w1H - 0.55, hz + 3.85, 0.24, 0.36, 0.24, CHOCHIN, CHOCHIN, 1.1);

    // First-story sweeping kawara lower roof eave
    const r1Y = w1Y + w1H;
    db(hx, r1Y, hz + 0.25, 16.4, 0.26, 7.6, TILE);
    db(hx, r1Y + 0.26, hz + 0.12, 14.8, 0.30, 6.2, TILE_L);
    // Upturned corner eave tips
    for (const sx of [-8.2, 8.2]) {
      for (const sz of [-3.5, 4.0]) db(hx + sx, r1Y + 0.14, hz + sz, 0.45, 0.18, 0.45, TILE);
    }

    // Second-story central upper pavilion (noble residence keep)
    const w2Y = r1Y + 0.56, w2H = 1.95;
    db(hx, w2Y, hz, 8.6, w2H, 3.8, PLASTER);
    db(hx, w2Y + 0.18, hz + 1.92, 7.0, 1.42, 0.08, SHOJI, SHOJI, 0.85);
    for (let px = -4.2; px <= 4.21; px += 1.4) {
      db(hx + px, w2Y, hz + 1.96, 0.14, w2H, 0.16, CEDAR_D);
    }
    db(hx, w2Y + w2H - 0.16, hz + 1.96, 8.8, 0.16, 0.18, CEDAR_D);
    // Sweeping 4-step upper irimoya roof + dark ridge + golden shachihoko finials
    const r2Y = w2Y + w2H;
    db(hx, r2Y, hz + 0.10, 11.2, 0.24, 5.8, TILE);
    db(hx, r2Y + 0.24, hz + 0.05, 9.6, 0.30, 4.6, TILE_L);
    db(hx, r2Y + 0.54, hz, 7.8, 0.32, 3.2, TILE);
    db(hx, r2Y + 0.86, hz, 6.2, 0.28, 1.8, TILE_L);
    db(hx, r2Y + 1.14, hz, 7.4, 0.22, 0.48, RIDGE);
    db(hx - 3.75, r2Y + 1.24, hz, 0.32, 0.48, 0.32, GOLD, GOLD, 0.45);
    db(hx + 3.75, r2Y + 1.24, hz, 0.32, 0.48, 0.32, GOLD, GOLD, 0.45);

    // Connected East Tea Pavilion Wing (Chashitsu)
    const tx = 9.2, tz = -13.2;
    db(tx, G, tz, 5.2, 0.44, 4.4, STONE_D);
    db(tx, G + 0.44, tz + 0.35, 5.8, 0.14, 5.0, CEDAR);
    db(tx, G + 0.58, tz, 4.4, 2.0, 3.6, PLASTER);
    db(tx, G + 0.74, tz + 1.82, 3.4, 1.48, 0.08, SHOJI, SHOJI, 0.85);
    db(tx + 2.22, G + 0.74, tz, 0.08, 1.48, 2.4, SHOJI, SHOJI, 0.75);
    for (const px of [-2.1, -0.7, 0.7, 2.1]) db(tx + px, G + 0.58, tz + 1.86, 0.12, 2.0, 0.14, CEDAR_D);
    db(tx, G + 2.58, tz + 0.15, 6.4, 0.22, 5.4, TILE);
    db(tx, G + 2.80, tz + 0.08, 5.0, 0.28, 4.0, TILE_L);
    db(tx, G + 3.08, tz, 3.4, 0.26, 2.4, TILE);
    db(tx, G + 3.34, tz, 4.0, 0.18, 0.36, RIDGE);

    // Connected West Guest Wing linking toward the Pagoda
    const wx = -9.8, wz = -13.4;
    db(wx, G, wz, 4.4, 0.44, 4.0, STONE_D);
    db(wx, G + 0.44, wz + 0.30, 5.0, 0.14, 4.6, CEDAR);
    db(wx, G + 0.58, wz, 3.8, 1.9, 3.2, PLASTER);
    db(wx, G + 0.74, wz + 1.62, 2.8, 1.40, 0.08, SHOJI, SHOJI, 0.80);
    db(wx, G + 2.48, wz + 0.12, 5.6, 0.22, 4.8, TILE);
    db(wx, G + 2.70, wz + 0.06, 4.2, 0.26, 3.4, TILE_L);
    db(wx, G + 2.96, wz, 3.2, 0.18, 0.34, RIDGE);
  }

  // ---- 2. Five-Tier Pagoda Landmark (North-West Overlook) -----------------
  {
    const x = -15.8, z = -13.4;
    db(x, G, z, 4.0, 0.40, 4.0, STONE_D);
    db(x, G + 0.40, z, 3.3, 0.18, 3.3, STONE);
    let topY = G + 0.58;
    for (let k = 0; k < 5; k++) {
      const w = 2.6 - k * 0.28;
      const h = 1.02 - k * 0.05;
      db(x, topY, z, w, h, w, TILE);
      db(x, topY + h * 0.35, z, w + 0.05, 0.26, w + 0.05, SHOJI, SHOJI, 0.50);
      db(x, topY, z, w + 0.07, 0.12, w + 0.07, VERM);
      db(x, topY + h, z, w + 0.88, 0.14, w + 0.88, TILE);
      db(x, topY + h + 0.14, z, w + 0.88, 0.06, w + 0.88, VERM);
      topY += h + 0.20;
    }
    db(x, topY, z, 0.16, 0.96, 0.16, GOLD, GOLD, 0.85);
    db(x, topY + 0.94, z, 0.28, 0.20, 0.28, GOLD, GOLD, 0.80);
    if (gardenAnchors && gardenAnchors.pagodas.n < gardenAnchors.pagodas.length) {
      const a = gardenAnchors.pagodas[gardenAnchors.pagodas.n++];
      a.x = x; a.z = z; a.gy = G + 0.58; a.fw = 2.6; a.fh = 2.6; a.h = 5.6; a.taper = 1;
    }
  }

  // ---- 3. Full 4-Sided Estate Perimeter Walls + 4 Security Gates (N/S/E/W)
  const wallSeg = (x, z, w, d) => {
    db(x, G, z, w, 0.36, d, STONE_D);
    db(x, G + 0.36, z, w * 0.96, 1.42, d * 0.96, PLASTER);
    db(x, G + 1.78, z, w + 0.28, 0.22, d + 0.28, TILE);
    db(x, G + 2.00, z, w + 0.10, 0.10, d + 0.10, RIDGE);
  };
  // Reusable Estate Security Gatehouse (Kabukimon + Guardhouse booths + warm lanterns)
  // axis === 0: gate opens along Z (sits on N/S wall); axis === 1: gate opens along X (sits on E/W wall)
  const securityGate = (x, z, axis, grand = false) => {
    const span = grand ? 3.8 : 3.2;
    const h = grand ? 3.2 : 2.7;
    for (const sgn of [-1, 1]) {
      const gx = x + (axis === 0 ? sgn * (span * 0.5 + 0.75) : 0);
      const gz = z + (axis === 1 ? sgn * (span * 0.5 + 0.75) : 0);
      // Flanking stone-based security guardhouse booth with warm glowing watch-window
      db(gx, G, gz, 1.35, 0.36, 1.35, STONE_D);
      db(gx, G + 0.36, gz, 1.20, 1.75, 1.20, PLASTER);
      db(gx, G + 1.05, gz, axis === 0 ? 0.85 : 1.24, 0.65, axis === 0 ? 1.24 : 0.85, SHOJI, SHOJI, 0.80);
      db(gx, G + 2.11, gz, 1.65, 0.18, 1.65, TILE);
      // Heavy cedar security gate pillar
      const px = x + (axis === 0 ? sgn * (span * 0.5 - 0.1) : 0);
      const pz = z + (axis === 1 ? sgn * (span * 0.5 - 0.1) : 0);
      db(px, G, pz, 0.44, 0.34, 0.44, STONE_D);
      db(px, G + 0.34, pz, 0.30, h - 0.34, 0.30, CEDAR_D);
      // Open wooden security gate door leaves swung open to welcome visitors
      const dx = x + (axis === 0 ? sgn * (span * 0.5 - 0.42) : 0.55);
      const dz = z + (axis === 1 ? sgn * (span * 0.5 - 0.42) : 0.55);
      db(dx, G + 0.25, dz, axis === 0 ? 0.12 : 0.95, 1.65, axis === 0 ? 0.95 : 0.12, CEDAR_M);
      // Hanging warm gatehouse lantern
      db(px + (axis === 1 ? -0.35 : 0), G + h - 0.65, pz + (axis === 0 ? 0.35 : 0), 0.22, 0.32, 0.22, CHOCHIN, CHOCHIN, 1.05);
    }
    // Overhead heavy timber lintel + tiered kawara gatehouse roof
    db(x, G + h - 0.18, z, axis === 0 ? span + 0.9 : 0.42, 0.26, axis === 0 ? 0.42 : span + 0.9, CEDAR_D);
    db(x, G + h + 0.08, z, axis === 0 ? span + 2.4 : 1.95, 0.24, axis === 0 ? 1.95 : span + 2.4, TILE);
    db(x, G + h + 0.32, z, axis === 0 ? span + 1.5 : 1.35, 0.24, axis === 0 ? 1.35 : span + 1.5, TILE_L);
    db(x, G + h + 0.56, z, axis === 0 ? span + 1.7 : 0.32, 0.16, axis === 0 ? 0.32 : span + 1.7, RIDGE);
  };

  // EAST perimeter wall + Grand East Security Gatehouse
  wallSeg(19.0, -9.6, 0.48, 12.2);
  wallSeg(19.0, 9.6, 0.48, 12.2);
  securityGate(19.0, 0, 1, true);

  // WEST perimeter wall + West Security Gatehouse
  wallSeg(-19.2, -9.6, 0.48, 12.2);
  wallSeg(-19.2, 9.6, 0.48, 12.2);
  securityGate(-19.2, 0, 1, false);

  // SOUTH perimeter wall + South Security Gatehouse
  wallSeg(-15.8, 16.4, 6.8, 0.48);
  wallSeg(6.6, 16.4, 24.8, 0.48);
  securityGate(-9.6, 16.4, 0, false);

  // NORTH perimeter wall + North-East Security Gatehouse
  wallSeg(-18.8, -16.4, 1.2, 0.48);
  wallSeg(17.8, -16.4, 2.8, 0.48);
  securityGate(14.0, -16.4, 0, false);

  // ---- 4. Ceremonial Vermillion Torii Gate (Inside East Entrance) ---------
  {
    const x = 15.2, z = 0;
    for (const s of [-1.85, 1.85]) {
      db(x, G, z + s, 0.56, 0.26, 0.56, STONE_D);
      db(x, G + 0.26, z + s, 0.40, 3.15, 0.40, VERM);
    }
    db(x, G + 3.41, z, 0.52, 0.24, 5.0, TILE);
    db(x, G + 3.65, z, 0.64, 0.14, 5.4, TILE);
    for (const s of [-2.75, 2.75]) db(x, G + 3.74, z + s, 0.58, 0.14, 0.34, TILE);
    db(x, G + 2.70, z, 0.30, 0.22, 4.4, VERM);
    db(x, G + 2.92, z, 0.22, 0.48, 0.54, "#25201a");
    if (gardenAnchors && gardenAnchors.torii.n < gardenAnchors.torii.length) {
      const a = gardenAnchors.torii[gardenAnchors.torii.n++];
      a.x = x; a.z = z; a.gy = G; a.axis = 1; a.span = 4.6; a.beamY = G + 3.80; a.phase = 0.3;
    }
  }

  // ---- 5. Dense Bamboo Groves (North-East, West, South-East — Swaying) ----
  {
    const groves = [
      [13.0, -11.2, 3.8, 0.2], [14.6, -12.0, 4.4, 1.3], [16.2, -11.4, 3.9, 2.4],
      [15.4, -13.4, 4.2, 3.5], [17.2, -12.8, 3.8, 4.6], [17.4, -10.2, 3.5, 5.1],
      [-17.4, -8.8, 3.6, 1.9], [-17.6, -6.8, 4.0, 3.1], [-17.4, 8.8, 3.5, 0.8],
      [16.8, 12.6, 3.6, 2.1], [17.4, 10.6, 4.0, 3.8],
    ];
    for (const [x, z, h, phase] of groves) {
      if (gardenAnchors && gardenAnchors.bamboos.n < gardenAnchors.bamboos.length) {
        const a = gardenAnchors.bamboos[gardenAnchors.bamboos.n++];
        a.x = x; a.z = z; a.gy = G; a.h = h; a.stalks = 3; a.phase = phase;
        a.ox[0] = -0.34; a.oz[0] = -0.24;
        a.ox[1] = 0.26; a.oz[1] = 0.16;
        a.ox[2] = -0.04; a.oz[2] = 0.40;
      } else {
        db(x, G, z, 0.16, h, 0.16, REED);
      }
      // Crisp stepped voxel bamboo leaf cluster
      db(x, G + h - 0.10, z, 0.82, 0.28, 0.82, "#4f8546");
      db(x + 0.24, G + h + 0.14, z - 0.18, 0.52, 0.22, 0.52, "#629c57");
      db(x - 0.22, G + h - 0.32, z + 0.20, 0.48, 0.20, 0.48, "#41733b");
    }
  }

  // ---- 6. Ishidoro Stone Lanterns (Warm Rhythm Lights Across Estate) ------
  let lIdx = 0;
  const lantern = (x, z) => {
    db(x, G, z, 0.64, 0.22, 0.64, STONE_D);
    db(x, G + 0.22, z, 0.24, 0.85, 0.24, STONE);
    db(x, G + 1.07, z, 0.52, 0.14, 0.52, STONE_D);
    db(x, G + 1.21, z, 0.36, 0.38, 0.36, STONE, AMBER, 0.85);
    db(x, G + 1.61, z, 0.72, 0.16, 0.72, STONE_D);
    db(x, G + 1.77, z, 0.46, 0.10, 0.46, STONE);
    db(x, G + 1.87, z, 0.16, 0.16, 0.16, STONE_L);
    addLantern(x, z, G + 1.40, G + 1.85, (lIdx++) * 0.27);
  };
  lantern(13.4, -3.2); lantern(13.4, 3.2);          // east torii approach
  lantern(-15.6, -2.6); lantern(-15.6, 2.6);        // west gate approach
  lantern(10.6, 11.4); lantern(-4.6, 14.8);         // koi pond & bridge banks
  lantern(-12.8, -9.6);                             // pagoda approach
  lantern(-5.4, -9.6); lantern(4.4, -9.6);          // estate mansion veranda

  // ---- 7. Sweeping Expanded Koi Pond (South & South-East) + Voxel Flora ---
  {
    const px = 3.8, pz = 12.6;
    db(px, G - 0.08, pz, 12.6, 0.10, 5.4, WATER, WATER_G, 0.48);
    db(px + 5.0, G - 0.08, pz - 2.0, 4.2, 0.10, 3.6, WATER, WATER_G, 0.48);
    // Register 18 water anchors for swimming koi, circular ripples, frogs & dragonflies
    for (let dx = -4.8; dx <= 5.2; dx += 1.65) {
      for (let dz = -1.6; dz <= 1.6; dz += 1.6) {
        addWater(px + dx, pz + dz, G - 0.02);
      }
    }
    addWater(px + 5.2, pz - 2.4, G - 0.02);
    addWater(px + 3.8, pz - 2.2, G - 0.02);

    // Stepped mossy voxel river boulders rimming the pond
    const rim = [
      [-6.4, -2.6, 0.85], [-4.6, -2.9, 0.72], [-2.6, -2.7, 0.82], [-0.4, -2.8, 0.76], [1.6, -2.7, 0.82], [3.0, -3.4, 0.90],
      [5.4, -3.9, 0.82], [7.2, -2.8, 0.90], [7.2, -0.8, 0.78], [6.6, 1.4, 0.88], [4.8, 2.8, 0.90], [2.8, 2.9, 0.76],
      [0.8, 2.8, 0.86], [-1.2, 2.9, 0.80], [-3.2, 2.8, 0.90], [-5.4, 2.6, 0.82], [-6.5, 0.8, 0.85], [-6.5, -1.0, 0.76],
    ];
    for (const [dx, dz, sz] of rim) {
      db(px + dx, G - 0.10, pz + dz, sz, sz * 0.42, sz * 0.86, (dx + dz) % 2 > 0 ? STONE : STONE_D);
      db(px + dx + 0.08, G + sz * 0.30, pz + dz - 0.06, sz * 0.62, 0.14, sz * 0.56, MOSS);
    }

    // Notched multi-voxel lily pads + multi-petal voxel lotus blossoms
    /** @type {[number, number, number, boolean][]} */
    const pads = [
      [-4.2, -1.2, 0.76, true], [-3.3, -0.5, 0.56, false], [-2.4, 1.5, 0.72, false],
      [-0.6, -1.4, 0.68, true], [0.2, -0.9, 0.52, false], [1.3, 1.4, 0.82, true],
      [2.2, 0.8, 0.58, false], [3.8, -1.4, 0.74, true], [4.6, 1.2, 0.70, false],
      [5.4, -2.0, 0.76, true], [6.0, -1.2, 0.54, false], [-1.5, 0.2, 0.60, false],
      [2.9, -0.2, 0.64, true], [-4.9, 1.2, 0.66, false], [4.1, -2.5, 0.62, true],
    ];
    for (const [dx, dz, sz, lotus] of pads) {
      db(px + dx, G + 0.02, pz + dz, sz, 0.04, sz * 0.86, PAD);
      db(px + dx + sz * 0.16, G + 0.02, pz + dz - sz * 0.14, sz * 0.68, 0.04, sz * 0.68, PAD_D);
      if (lotus) {
        const lCol = dx > 0 ? PINK : PINK_L;
        db(px + dx, G + 0.06, pz + dz, 0.32, 0.10, 0.16, lCol);
        db(px + dx, G + 0.06, pz + dz, 0.16, 0.10, 0.32, lCol);
        db(px + dx, G + 0.14, pz + dz, 0.12, 0.10, 0.12, "#fde68a", "#fde68a", 0.35);
      }
    }

    // Tall voxel water reeds & brown cattails along pond banks
    const reeds = [
      [-5.6, -2.0], [-5.3, -1.6], [6.4, -3.0], [6.6, -2.4],
      [5.9, 2.0], [5.5, 2.2], [-4.8, 2.1], [2.0, -2.3], [6.2, -0.4],
    ];
    for (const [dx, dz] of reeds) {
      for (let k = 0; k < 3; k++) {
        const h = 0.68 + (k % 3) * 0.24;
        db(px + dx + (k - 1) * 0.15, G, pz + dz + (k === 1 ? 0.14 : -0.09), 0.06, h, 0.06, REED);
        if (k === 1) db(px + dx, G + h - 0.14, pz + dz + 0.14, 0.10, 0.20, 0.10, "#6b4423");
      }
    }
  }

  // ---- 8. Taiko-Bashi Arched Wooden Bridge (Crossing Pond West Lobe) ------
  {
    const bx = -3.4, bz = 12.6, segs = 6;
    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs;
      const dx = (t - 0.5) * 4.8;
      const y = G + 0.68 * Math.sin(Math.PI * t);
      db(bx + dx, y - 0.06, bz, 0.92, 0.16, 1.28, CEDAR);
      if (i % 2 === 0 || i === segs - 1) {
        for (const s of [-0.58, 0.58]) {
          db(bx + dx, y + 0.10, bz + s, 0.11, 0.54, 0.11, VERM);
          db(bx + dx, y + 0.64, bz + s, 0.14, 0.12, 0.14, GOLD, GOLD, 0.35);
        }
      }
      db(bx + dx, y + 0.58, bz - 0.58, 0.94, 0.08, 0.10, VERM);
      db(bx + dx, y + 0.58, bz + 0.58, 0.94, 0.08, 0.10, VERM);
    }
    db(bx - 2.6, G, bz, 0.90, 0.55, 1.50, STONE_D);
    db(bx + 2.6, G, bz, 0.90, 0.55, 1.50, STONE_D);
  }

  // ---- 9. Ultra-Detailed Crisp Voxel Trees (Sakura, Kaede Maple, Niwaki) --
  const sakura = (x, z, sc = 1) => {
    // Flared voxel roots + crooked multi-segment bark trunk + upper branches
    db(x, G, z, 0.62 * sc, 0.28 * sc, 0.62 * sc, CEDAR_D);
    db(x + 0.24 * sc, G, z - 0.18 * sc, 0.32 * sc, 0.16 * sc, 0.28 * sc, CEDAR_D);
    db(x - 0.22 * sc, G, z + 0.20 * sc, 0.28 * sc, 0.14 * sc, 0.30 * sc, CEDAR_D);
    db(x, G + 0.24 * sc, z, 0.38 * sc, 1.05 * sc, 0.38 * sc, CEDAR_D);
    db(x + 0.12 * sc, G + 1.15 * sc, z - 0.08 * sc, 0.30 * sc, 0.80 * sc, 0.30 * sc, CEDAR_M);
    db(x + 0.52 * sc, G + 1.55 * sc, z + 0.28 * sc, 0.72 * sc, 0.16 * sc, 0.18 * sc, CEDAR_D);
    db(x - 0.50 * sc, G + 1.65 * sc, z - 0.30 * sc, 0.68 * sc, 0.16 * sc, 0.18 * sc, CEDAR_D);
    // Multi-tiered crisp stepped voxel blossom canopy + overhangs + hanging tendrils
    db(x, G + 1.78 * sc, z, 2.75 * sc, 0.58 * sc, 2.75 * sc, PINK);
    db(x + 0.15 * sc, G + 2.34 * sc, z - 0.10 * sc, 2.15 * sc, 0.52 * sc, 2.15 * sc, PINK_L);
    db(x - 0.10 * sc, G + 2.84 * sc, z + 0.08 * sc, 1.35 * sc, 0.40 * sc, 1.35 * sc, PINK_W);
    db(x - 1.05 * sc, G + 1.68 * sc, z + 0.85 * sc, 1.15 * sc, 0.50 * sc, 1.15 * sc, PINK_D);
    db(x + 1.10 * sc, G + 1.85 * sc, z - 0.75 * sc, 1.05 * sc, 0.48 * sc, 1.05 * sc, PINK_L);
    db(x + 0.90 * sc, G + 1.58 * sc, z + 0.95 * sc, 0.95 * sc, 0.42 * sc, 0.95 * sc, PINK);
    db(x - 0.95 * sc, G + 1.90 * sc, z - 0.90 * sc, 0.95 * sc, 0.44 * sc, 0.95 * sc, PINK_L);
    // Hanging sakura blossom tendrils + fallen petal specks on ground
    db(x - 1.25 * sc, G + 1.32 * sc, z + 0.95 * sc, 0.24 * sc, 0.42 * sc, 0.24 * sc, PINK_L);
    db(x + 1.25 * sc, G + 1.44 * sc, z - 0.80 * sc, 0.22 * sc, 0.45 * sc, 0.22 * sc, PINK_D);
    db(x + 0.70 * sc, G + 0.02, z + 0.65 * sc, 0.24, 0.03, 0.22, PINK_L);
    db(x - 0.65 * sc, G + 0.02, z - 0.55 * sc, 0.22, 0.03, 0.24, PINK);
    addTree(x, z, 3.0 * sc, 1);
  };
  const kaede = (x, z, sc = 1) => {
    db(x, G, z, 0.54 * sc, 0.24 * sc, 0.54 * sc, CEDAR_D);
    db(x, G + 0.22 * sc, z, 0.34 * sc, 1.48 * sc, 0.34 * sc, CEDAR_D);
    db(x + 0.44 * sc, G + 1.38 * sc, z - 0.24 * sc, 0.60 * sc, 0.14 * sc, 0.16 * sc, CEDAR_M);
    db(x, G + 1.58 * sc, z, 2.35 * sc, 0.52 * sc, 2.35 * sc, MAPLE);
    db(x - 0.14 * sc, G + 2.08 * sc, z + 0.12 * sc, 1.78 * sc, 0.48 * sc, 1.78 * sc, MAPLE_L);
    db(x + 0.10 * sc, G + 2.54 * sc, z - 0.08 * sc, 1.08 * sc, 0.36 * sc, 1.08 * sc, MAPLE_G);
    db(x + 0.92 * sc, G + 1.50 * sc, z - 0.68 * sc, 0.98 * sc, 0.44 * sc, 0.98 * sc, MAPLE_D);
    db(x - 0.88 * sc, G + 1.62 * sc, z + 0.72 * sc, 0.92 * sc, 0.42 * sc, 0.92 * sc, MAPLE_L);
    db(x + 0.78 * sc, G + 1.35 * sc, z + 0.78 * sc, 0.82 * sc, 0.38 * sc, 0.82 * sc, MAPLE);
    db(x + 0.55 * sc, G + 0.02, z - 0.48 * sc, 0.22, 0.03, 0.20, MAPLE_L);
    addTree(x, z, 2.6 * sc, 0);
  };
  const niwakiPine = (x, z, sc = 1) => {
    db(x, G, z, 0.46 * sc, 0.22 * sc, 0.46 * sc, CEDAR_D);
    db(x, G + 0.20 * sc, z, 0.28 * sc, 1.10 * sc, 0.28 * sc, CEDAR_D);
    db(x - 0.42 * sc, G + 0.85 * sc, z + 0.22 * sc, 0.56 * sc, 0.14 * sc, 0.14 * sc, CEDAR_M);
    db(x + 0.44 * sc, G + 1.12 * sc, z - 0.20 * sc, 0.54 * sc, 0.14 * sc, 0.14 * sc, CEDAR_M);
    // Flat-bottomed stepped voxel pine cloud pads
    db(x - 0.68 * sc, G + 0.94 * sc, z + 0.30 * sc, 1.25 * sc, 0.34 * sc, 1.15 * sc, PINE_D);
    db(x - 0.68 * sc, G + 1.26 * sc, z + 0.30 * sc, 0.82 * sc, 0.20 * sc, 0.76 * sc, PINE);
    db(x + 0.68 * sc, G + 1.22 * sc, z - 0.28 * sc, 1.18 * sc, 0.34 * sc, 1.08 * sc, PINE);
    db(x + 0.68 * sc, G + 1.54 * sc, z - 0.28 * sc, 0.76 * sc, 0.20 * sc, 0.72 * sc, PINE_L);
    db(x, G + 1.56 * sc, z, 1.32 * sc, 0.36 * sc, 1.22 * sc, PINE);
    db(x, G + 1.90 * sc, z, 0.84 * sc, 0.22 * sc, 0.78 * sc, PINE_L);
    addTree(x, z, 2.1 * sc, 2);
  };

  // Dense, rich perimeter & courtyard forest canopy (19 detailed voxel trees)
  sakura(-15.0, -4.8, 1.08);
  sakura(-14.6, 5.8, 1.04);
  sakura(-16.4, 12.6, 0.92);
  sakura(15.2, 6.2, 1.0);
  sakura(15.8, -6.2, 0.96);
  sakura(-12.4, -14.8, 0.94);
  sakura(12.2, -13.4, 0.92);
  kaede(-16.2, -2.4, 0.92);
  kaede(-16.2, 3.0, 0.98);
  kaede(-13.8, 11.2, 0.96);
  kaede(15.6, -3.6, 0.90);
  kaede(15.6, 3.4, 0.92);
  kaede(12.4, 13.0, 0.94);
  niwakiPine(-11.6, 10.6, 0.95);
  niwakiPine(-12.2, -10.8, 0.90);
  niwakiPine(12.2, -8.2, 0.90);
  niwakiPine(13.8, 9.6, 0.92);
  niwakiPine(-7.2, -10.4, 0.80);
  niwakiPine(6.6, -10.2, 0.82);

  // ---- 10. Karesansui Raked-Sand Zen Gardens & Layered Stone Triads -------
  const rake = (x, z, w, d) => {
    db(x, G, z, w, 0.08, d, SAND);
    for (let i = 0; i < Math.floor(d / 0.50); i++) {
      db(x, G + 0.06, z - d / 2 + 0.32 + i * 0.50, w - 0.3, 0.05, 0.14, GROOVE);
    }
  };
  rake(-9.6, 12.6, 6.4, 3.6);
  // Sculpted stepped voxel zen stone triad in the raked sand
  db(-10.4, G + 0.06, 12.4, 0.96, 0.56, 0.84, STONE_D);
  db(-10.4, G + 0.62, 12.4, 0.62, 0.34, 0.54, STONE);
  db(-9.2, G + 0.06, 13.0, 0.68, 0.44, 0.62, STONE);
  db(-11.3, G + 0.06, 13.2, 0.54, 0.30, 0.50, STONE_L);

  rake(13.2, 5.2, 3.6, 2.4);
  db(13.2, G + 0.06, 5.2, 0.72, 0.46, 0.64, STONE);
  db(13.2, G + 0.52, 5.2, 0.42, 0.22, 0.38, MOSS);

  // ---- 11. Dense Voxel Moss Mounds, Ferns, & Flowering Azalea Shrubs ------
  const mounds = [
    [-13.4, -12.0, 1.2], [11.8, -10.2, 1.15], [11.4, 14.4, 1.3], [-6.8, 15.0, 1.2],
    [16.8, 3.4, 1.1], [-17.0, -3.4, 1.15], [-13.6, 2.8, 1.05], [-13.2, -7.2, 1.05],
    [13.0, -5.2, 1.1], [-2.2, -9.8, 1.0], [5.8, -9.8, 1.05], [-13.6, 8.2, 1.15],
    [13.4, 8.0, 1.1], [-14.2, -1.6, 0.95], [13.8, -1.6, 0.95], [16.8, -8.4, 1.2],
  ];
  for (const [x, z, s] of mounds) {
    db(x, G, z, s * 1.1, 0.26, s * 0.95, MOSS);
    db(x + 0.08, G + 0.26, z - 0.06, s * 0.68, 0.18, s * 0.60, MOSS_L);
    db(x - 0.14, G + 0.42, z + 0.10, 0.26, 0.18, 0.26, FERN);
  }
  /** @type {[number, number, string][]} */
  const shrubs = [
    [-13.0, -10.6, PINK], [12.4, -9.4, PINK_L], [-6.2, 15.0, "#f8fafc"],
    [11.8, 13.8, PINK], [-13.4, 3.4, MAPLE_L], [14.2, -4.4, PINK_L],
    [-14.8, 2.0, PINK], [14.6, 2.0, PINK_L], [-8.4, -10.2, PINK_W], [8.2, -10.2, PINK],
  ];
  for (const [x, z, c] of shrubs) {
    db(x, G, z, 0.72, 0.34, 0.72, PINE);
    db(x + 0.04, G + 0.34, z - 0.04, 0.48, 0.22, 0.48, MOSS_L);
    db(x - 0.10, G + 0.42, z + 0.10, 0.20, 0.16, 0.20, c);
    db(x + 0.16, G + 0.38, z - 0.12, 0.18, 0.14, 0.18, c);
  }

  // ---- 12. Stepping-Stone Promenades Connecting All 4 Gates & Estate ------
  const path = [
    // East gate -> Torii -> Courtyard
    [17.6, 0.0], [16.4, 0.0], [15.2, 0.0], [14.0, 0.0], [13.2, 1.4], [12.6, 2.8],
    // West gate -> Courtyard
    [-17.8, 0.0], [-16.6, 0.0], [-15.4, 0.0], [-14.2, 0.0], [-13.0, 0.0],
    // South gate -> Sand garden -> Bridge
    [-9.6, 15.2], [-9.6, 14.2], [-7.4, 13.2], [-6.2, 12.6],
    // Estate front veranda steps -> Garden
    [-0.5, -9.2], [-0.5, -8.3], [-4.8, -9.4], [2.8, -9.4],
    // North-East gate -> Bamboo path
    [14.0, -15.0], [14.0, -13.8], [13.6, -12.4],
  ];
  for (const [x, z] of path) {
    db(x, G - 0.01, z, 0.62, 0.10, 0.52, STONE_L);
  }

  // worm#183 (J1): the great cedar of the south bank — two instanced
  // batches, no anchor-pool writes, no db() meshes. ctx.cedarPose is a
  // review-only seam; the product always renders the shipping pose (3).
  buildGreatCedar(ctx);

  // worm#186 (J2): the timber works fitted into the cedar's real forks —
  // five material batches (timber/stone/copper/fiber/glow), no anchor-pool
  // writes, no db() meshes. ctx.worksPose is a review-only seam; the product
  // always renders the shipping pose (3, occupied shrine).
  buildGardenWorks(ctx);
}
