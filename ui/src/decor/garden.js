// Zen-garden arena decor (worm#55). Static kit identity for the GARDEN theme
// on the arena board: five-tier pagoda landmark, vermillion torii, ishidoro
// stone lanterns with warm flame boxes, a koi pond with static koi + rim
// stones, an arched taiko-bashi bridge, bamboo grove, sakura/maple/bonsai,
// moss mounds, raked-sand (karesansui) patches and a stepping-stone path from
// the torii to the pond. Muted base (stone grays, dark tile, moss) with
// saturated accents (vermillion, sakura pink, koi orange, lantern amber) —
// the Phantom Blade Zero principle from issue #55.
//
// Weather re-skin here rides the generic systems: registry atmosphere (dark
// palette + RAIN hint), weatherFx precip/volume, residue tints on the ground
// and the decorMats wetness loop in applyWeatherLook. The animated living
// layer (koi motion, rain ripples, lantern flicker, snow caps, fireflies,
// petal drift) lives in src/rigs/garden.js on the streamed sandbox world.
const VERM = "#e34234";        // torii / bridge posts / pagoda trim
const TILE = "#262a33";        // pagoda dark tile + kasagi caps
const STONE = "#6d7a72";       // cpal.rock — lanterns, rim, paths
const STONE_D = "#4a544e";     // shaded stone
const STONE_L = "#8a948e";     // lit stone
const MOSS = "#2f4f34";        // muted moss green
const MOSS_L = "#3a5e40";      // fern-lit moss
const SAND = "#c9c2ae";        // raked sand field
const GROOVE = "#a89f8a";      // rake groove shadow
const PINK = "#f9a8d4";        // sakura canopy
const PINK_L = "#fbcfe8";      // sakura highlight
const MAPLE = "#dc2626";       // kaede red
const MAPLE_L = "#ea580c";     // kaede highlight
const KOI = "#fb923c";         // koi orange (cpal.food)
const KOI_W = "#f8fafc";       // koi white
const WATER = "#0b1d2a";       // dark water navy
const WATER_G = "#12293a";     // pond glow (emissive)
const AMBER = "#fbbf24";       // lantern flame (emissive)
const GOLD = "#f5c542";        // pagoda sorin (emissive)
const BAMBOO = "#4d7c4f";
const BAMBOO_L = "#6a994e";
const BAMBOO_D = "#3a5a3b";
const TRUNK = "#5c4033";
const WOOD = "#7c4a21";
const WOOD_D = "#5c4033";

export function build(ctx) {
  const { db } = ctx;
  const G = -0.5;   // arena ground top

  // ---- Five-tier pagoda landmark (north-west backdrop) -------------------
  {
    const x = -16, z = -13.5;
    db(x, G, z, 3.6, 0.35, 3.6, STONE_D);            // stone platform
    db(x, G + 0.35, z, 3.0, 0.18, 3.0, STONE);       // platform lip
    let topY = G + 0.53;
    for (let k = 0; k < 5; k++) {
      const w = 2.5 - k * 0.3;
      const h = 1.0 - k * 0.06;
      db(x, topY, z, w, h, w, TILE);                 // dark-tile body
      db(x, topY, z, w + 0.06, 0.12, w + 0.06, VERM); // trim band at body base
      db(x, topY + h, z, w + 0.75, 0.14, w + 0.75, TILE);  // eave slab (wider)
      db(x, topY + h + 0.14, z, w + 0.75, 0.05, w + 0.75, VERM); // eave trim
      topY += h + 0.19;
    }
    db(x, topY, z, 0.16, 0.9, 0.16, GOLD, GOLD, 0.9); // sorin spire
    db(x, topY + 0.9, z, 0.26, 0.14, 0.26, GOLD, GOLD, 0.7); // sorin jewel
  }

  // ---- Bamboo grove (north-east) ------------------------------------------
  {
    const stalks = [
      [14.8, -11.2, 3.4], [15.6, -12.6, 4.1], [16.4, -11.0, 2.9],
      [17.2, -12.9, 3.8], [15.0, -14.2, 3.2], [16.0, -14.6, 4.3],
      [17.4, -14.0, 3.0], [18.0, -11.8, 3.6], [16.8, -15.4, 2.7],
    ];
    for (const [x, z, h] of stalks) {
      const c = (x * 7 + z * 13) % 2 > 0 ? BAMBOO : BAMBOO_L;
      db(x, G, z, 0.16, h, 0.16, c);
      for (let j = 0.9; j < h; j += 0.9) db(x, G + j, z, 0.19, 0.06, 0.19, BAMBOO_D); // nodes
      db(x, G + h, z, 0.5, 0.34, 0.5, "#5f8f52");    // leaf crown
      db(x + 0.22, G + h - 0.4, z + 0.15, 0.34, 0.2, 0.34, "#5f8f52");
    }
  }

  // ---- Torii gate (east entrance, path axis along z) ----------------------
  {
    const x = 15.5, z = 0;
    for (const s of [-1.7, 1.7]) {
      db(x, G, z + s, 0.42, 3.2, 0.42, VERM);        // pillars
      db(x, G, z + s, 0.56, 0.22, 0.56, STONE_D);    // stone footing
    }
    db(x, G + 3.2, z, 0.5, 0.24, 4.7, TILE);         // kasagi (dark cap)
    db(x, G + 3.44, z, 0.62, 0.14, 5.0, TILE);       // kasagi top slab
    db(x, G + 2.55, z, 0.3, 0.2, 4.0, VERM);         // nuki tie beam
    db(x, G + 2.75, z, 0.22, 0.45, 0.5, STONE_D);    // gakuzuka tablet
  }

  // ---- Ishidoro stone lanterns (rhythm lights along path + pond) ----------
  const lantern = (x, z) => {
    db(x, G, z, 0.62, 0.22, 0.62, STONE_D);          // base
    db(x, G + 0.22, z, 0.24, 0.85, 0.24, STONE);     // pole
    db(x, G + 1.07, z, 0.5, 0.14, 0.5, STONE_D);     // platform
    db(x, G + 1.21, z, 0.4, 0.4, 0.4, STONE, AMBER, 1.15); // fire box (glow)
    db(x, G + 1.61, z, 0.62, 0.18, 0.62, STONE_D);   // roof cap
    db(x, G + 1.79, z, 0.16, 0.16, 0.16, STONE_L);   // hoju finial
  };
  lantern(13.8, -3.4); lantern(13.8, 3.4);           // flanking the torii path
  lantern(6.2, 12.1); lantern(-5.6, 14.4);           // pond + bridge side

  // ---- Koi pond (south) with rim stones, static koi, saiseki --------------
  {
    const px = 2.5, pz = 12.6;
    db(px, G - 0.08, pz, 7.6, 0.1, 4.6, WATER, WATER_G, 0.4); // glowing water
    // rim stones (irregular ring)
    const rim = [
      [-3.9, -2.4], [-2.6, -2.6], [-1.2, -2.35], [0.3, -2.5], [1.8, -2.3], [3.2, -2.5], [4.0, -1.6],
      [-3.9, 2.3], [-2.4, 2.55], [-0.9, 2.35], [0.6, 2.5], [2.1, 2.3], [3.5, 2.5], [4.1, 1.4],
      [-4.2, -0.8], [-4.1, 0.9], [4.3, -0.3], [4.2, 0.7],
    ];
    for (const [dx, dz] of rim) {
      const s = 0.3 + ((dx * 31 + dz * 17) % 5) * 0.06;
      db(px + dx, G - 0.1, pz + dz, s, 0.26, s * 0.8, (dx + dz) % 2 > 0 ? STONE : STONE_D);
    }
    // static koi — orange/white on dark water, slight rotations
    const koi = [
      [-2.2, -0.9, 0.5], [0.8, 1.1, -0.9], [2.6, -1.2, 2.2],
      [-0.4, -0.2, 1.1], [1.9, 0.6, -2.0],
    ];
    for (const [dx, dz, ry] of koi) {
      const c = (dx * 13 + dz * 29) % 3 > 0 ? KOI : KOI_W;
      const m = db(px + dx, G - 0.02, pz + dz, 0.52, 0.1, 0.2, c, c, 0.35);
      m.rotation.y = ry;
    }
    // saiseki stepping stones crossing the north-east corner
    for (let i = 0; i < 4; i++) db(px + 2.6 + i * 0.55, G - 0.02, pz - 2.9 + i * 0.5, 0.34, 0.14, 0.34, STONE_L);
  }

  // ---- Taiko-bashi arched bridge (west of the pond, along x) --------------
  {
    const bx = -4.8, bz = 12.6, segs = 5;
    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs;                     // 0..1 across the span
      const dx = (t - 0.5) * 4.4;
      const y = G + 0.55 * Math.sin(Math.PI * t);     // arch profile
      db(bx + dx, y - 0.07, bz, 0.95, 0.16, 1.1, WOOD);       // deck plank
      if (i % 2 === 0 || i === segs - 1) {
        for (const s of [-0.5, 0.5]) {
          db(bx + dx, y + 0.09, bz + s, 0.1, 0.5, 0.1, VERM); // railing posts
        }
      }
      db(bx + dx, y + 0.55, bz, 0.95, 0.07, 1.16, WOOD_D);    // handrail
    }
    // abutment stones at both ends
    db(bx - 2.5, G, bz, 0.7, 0.5, 1.3, STONE_D);
    db(bx + 2.5, G, bz, 0.7, 0.5, 1.3, STONE_D);
  }

  // ---- Sakura (west side) + kaede maples (west + north) -------------------
  const sakura = (x, z) => {
    db(x, G, z, 0.42, 1.7, 0.42, TRUNK);
    db(x, G + 1.7, z, 2.5, 1.15, 2.5, PINK);
    db(x - 0.5, G + 2.5, z + 0.4, 1.5, 0.7, 1.5, PINK_L);
    db(x + 0.7, G + 2.3, z - 0.5, 1.1, 0.55, 1.1, PINK);
  };
  const kaede = (x, z) => {
    db(x, G, z, 0.38, 1.5, 0.38, TRUNK);
    db(x, G + 1.5, z, 2.1, 1.0, 2.1, MAPLE);
    db(x + 0.4, G + 2.2, z - 0.3, 1.2, 0.6, 1.2, MAPLE_L);
  };
  sakura(-15, -4.5); sakura(-14.5, 6.5);
  kaede(-16.5, 1); kaede(8.5, -13);

  // ---- Bonsai on a stone plinth (south-west) ------------------------------
  {
    const x = -12.5, z = 10.5;
    db(x, G, z, 1.0, 0.55, 0.8, STONE_D);            // plinth
    db(x - 0.15, G + 0.55, z, 0.16, 0.5, 0.16, TRUNK); // twisted trunk
    db(x + 0.12, G + 0.95, z + 0.08, 0.14, 0.35, 0.14, TRUNK);
    db(x, G + 1.2, z, 0.95, 0.45, 0.75, "#2f6b3f");  // miniature canopy
    db(x + 0.3, G + 1.5, z - 0.1, 0.45, 0.28, 0.4, "#3a7d4c");
  }

  // ---- Raked-sand (karesansui) patches with groove rows -------------------
  const rake = (x, z, w, d) => {
    db(x, G, z, w, 0.07, d, SAND);
    for (let i = 0; i < Math.floor(d / 0.55); i++) {
      db(x, G + 0.05, z - d / 2 + 0.35 + i * 0.55, w - 0.3, 0.05, 0.14, GROOVE);
    }
  };
  rake(-8.5, 13.5, 6.0, 3.2);   // large patch west of the bridge
  rake(12.8, 7.8, 3.4, 2.2);    // small patch by the torii path

  // ---- Stepping-stone path: torii → pond ----------------------------------
  {
    const path = [[13.6, 2.2], [12.4, 4.0], [11.0, 5.9], [9.4, 7.6], [7.6, 9.2], [6.0, 10.8]];
    for (const [x, z] of path) db(x, G - 0.02, z, 0.55, 0.12, 0.45, STONE_L);
  }

  // ---- Moss mounds + muted flower accents ---------------------------------
  const mounds = [[-13, -12], [12.6, -12.4], [6.2, 15.0], [-7.2, 14.6], [17.2, 4.2], [-17.2, -2.2], [10.8, 13.8]];
  for (const [x, z] of mounds) {
    const s = 0.9 + ((x * 17 + z * 23) % 4) * 0.18;
    db(x, G, z, s, 0.3, s * 0.85, (x + z) % 2 > 0 ? MOSS : MOSS_L);
  }
  const flowers = [[-12.8, -11.2, PINK], [12.9, -11.0, PINK_L], [-6.8, 15.2, "#ffffff"], [11.2, 14.2, PINK]];
  for (const [x, z, c] of flowers) {
    db(x, G, z, 0.1, 0.4, 0.1, MOSS_L);
    db(x, G + 0.4, z, 0.26, 0.22, 0.26, c);
  }
}