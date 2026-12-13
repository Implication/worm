// Named NPC Residents (worm#110): a small cast of persistent, NAMED central
// NPCs that coexist alongside the generic ecosystem.js worms and live out
// visible routines in the sandbox world. Pure module — no DOM, no three.js,
// no event bus — so the cast and the state machine are unit-testable
// (ui/test/residents.test.mjs) and deterministic per (world seed, theme).
//
// ARCHETYPE CONTRACT (theme-agnostic):
//   HERO     — walks the districts, answers newly constructed buildings,
//              heads home when the sky turns.
//   VILLAIN  — nosy and restless: investigates the widest radius of anything
//              new, but still shelters when the weather does.
//   KEEPER   — the caretaker: the broadest landmark pilgrim, slow to be
//              distracted by construction.
//   ANOMALY  — the universal easter-egg class: EXISTS IN EVERY WORLD even
//              when gloriously out of place. It never shelters (storms are
//              its favourite weather) and seeks landmarks further than any
//              other resident. Theme casts may skin it, never remove it.
//
// THEME CASTS ARE DATA: THEME_CASTS overrides archetype names/colors/species/
// flavor per theme; any theme without an entry falls back to the archetype
// defaults, so every theme works out of the box (AC: universal ANOMALY +
// data-driven casts).
//
// DETERMINISM: the cast is a pure function of (seed, themeId) via a local
// mulberry32 (same pattern as ecosystem.js), and the routine state machine
// advances on integer ticks only — no wall clock, no Math.random. Residents
// REACT to the live world (weather, ledger mutations, landmarks) through the
// step context, so their behavior is a function of (cast, tick, world state).
//
// MILESTONES → LIVING WORLD FEED (#109): stepResidents returns feed-ready
// milestone records; game.js appends them to the chronicle as
// RESIDENT_MILESTONE events (log/lore only — NO footprint, consistent with
// worm#106/#109: residents never reshape terrain, they witness it). The x,y
// anchor makes feed entries clickable camera focuses for free.

import { resolveThemeWeather } from "./data.js";
import { slotPlan, defaultArchitecture } from "./architecture.js";
import { SPECIES_BY_ID, SPECIES_IDS } from "./species.js";

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** The archetype class contract — order is the cast order (one of each). */
export const ARCHETYPE_IDS = Object.freeze(["HERO", "VILLAIN", "KEEPER", "ANOMALY"]);

/** Life milestones residents log into the Living World Feed. */
export const MILESTONE_KINDS = Object.freeze(["ARRIVED", "SHELTERED", "INVESTIGATED", "VISITED"]);

/** Routine states of the deterministic state machine. */
export const RESIDENT_STATES = Object.freeze(["IDLE", "WANDER", "SHELTER", "INVESTIGATE", "VISIT"]);

/** Moods (display/probe only — derived from the routine, never random). */
export const RESIDENT_MOODS = Object.freeze(["CALM", "CURIOUS", "ALARMED", "DELIGHTED"]);

/**
 * Archetype class defaults. `names` is the fallback name pool; themes may
 * override it (and color/species/flavor) via THEME_CASTS. `temperament`
 * fields are plain integers the state machine reads — data, not code forks.
 */
export const ARCHETYPE_REGISTRY = Object.freeze({
  HERO: Object.freeze({
    id: "HERO",
    label: "Hero",
    blurb: "Walks the districts, answers new construction, heads home when the sky turns.",
    universal: false,
    color: "#60a5fa",
    names: ["Captain Meridian", "The Warden", "Solene the Steadfast", "Bram Token"],
    flavor: "keeps the district honest and the streetlights counted.",
    investigateRadius: 16,
    visitRadius: 32,
    shelter: true,
  }),
  VILLAIN: Object.freeze({
    id: "VILLAIN",
    label: "Villain",
    blurb: "Nosy and restless — investigates anything new first, shelters when pushed.",
    universal: false,
    color: "#f87171",
    names: ["The Ash Broker", "Vex of the Short Cut", "Marrow", "The Quiet Tenant"],
    flavor: "collects the debts the city forgot it owed.",
    investigateRadius: 20,
    visitRadius: 20,
    shelter: true,
  }),
  KEEPER: Object.freeze({
    id: "KEEPER",
    label: "Keeper",
    blurb: "The caretaker: slow to be distracted, devoted to the landmarks.",
    universal: false,
    color: "#fbbf24",
    names: ["The Lantern Tender", "Keeper of the Moss", "Old Basalt", "The Gatekeeper"],
    flavor: "counts the streetlights; fixes the ones that lie.",
    investigateRadius: 12,
    visitRadius: 44,
    shelter: true,
  }),
  ANOMALY: Object.freeze({
    id: "ANOMALY",
    label: "Anomaly",
    blurb: "The universal easter egg: in every world, gloriously out of place, never shelters.",
    universal: true,
    color: "#c084fc",
    names: ["The Uninvited Guest", "The Tourist", "Someone's Lost Mittens", "The Doubt"],
    flavor: "is exactly where it has no business being, and knows it.",
    investigateRadius: 28,
    visitRadius: 64,
    shelter: false, // the easter egg: storms are its favourite weather
  }),
});

/**
 * Per-theme archetype casts (data, not code): names/color/species/flavor
 * overrides keyed by theme id, then archetype id. A theme with no entry (or
 * no entry for one archetype) falls back to ARCHETYPE_REGISTRY defaults —
 * every theme works out of the box. Themes MAY skin the ANOMALY but can
 * never remove it (the cast loop always includes every ARCHETYPE_IDS entry).
 */
export const THEME_CASTS = Object.freeze({
  CYBER: Object.freeze({
    HERO: Object.freeze({
      names: ["Neon Sentinel", "Vector Paladine", "Chief Meridian"],
      color: "#22d3ee", species: "APEX",
      flavor: "walks the grid the way it was meant to be walked — straight, lit, and watched.",
    }),
    VILLAIN: Object.freeze({
      names: ["Proxy Wraith", "Null Subtitle", "The Rent-Seeker"],
      color: "#ec4899", species: "SPRINT",
      flavor: "collects debts the city forgot it owed.",
    }),
    KEEPER: Object.freeze({
      names: ["Gridkeeper Unit-7", "Sysop Marta", "The Lamplighter"],
      color: "#f59e0b", species: "CAUTIOUS",
      flavor: "counts the streetlights; fixes the ones that lie.",
    }),
    ANOMALY: Object.freeze({
      names: ["The Lost Tourist", "Professor Bramblewick", "Madame Vex of the Traveling Bureau"],
      color: "#a78bfa", species: "SCAVENGER",
      flavor: "a 1920s explorer with a map of a city that does not exist — and is making full use of the amenities.",
    }),
  }),
  MATRIX: Object.freeze({
    HERO: Object.freeze({
      names: ["The Prodigal Script", "The Oracle's Regret", "Sati the Unbanned"],
      color: "#22c55e", species: "SCAVENGER",
      flavor: "reads every line of code and forgives most of them.",
    }),
    VILLAIN: Object.freeze({
      names: ["Null the Unindexed", "The Recusant", "Agent Prism-9"],
      color: "#ef4444", species: "SPRINT",
      flavor: "has not been declared, and prefers it that way.",
    }),
    KEEPER: Object.freeze({
      names: ["The Gardener of Roots", "Cache-Warden Osei"],
      color: "#84cc16", species: "CAUTIOUS",
      flavor: "waters the roots; prunes nothing.",
    }),
    ANOMALY: Object.freeze({
      names: ["A Rubber Duck, Unrecruited", "The Doubt"],
      color: "#fbbf24", species: "SCAVENGER",
      flavor: "never took the red pill; insists the simulation has a terms-of-service violation.",
    }),
  }),
  GARDEN: Object.freeze({
    HERO: Object.freeze({
      names: ["The Heron Knight", "Lady Wisteria", "Sensei of the Short Path"],
      color: "#e2e8f0", species: "APEX",
      flavor: "stands very still, then somehow is already there.",
    }),
    VILLAIN: Object.freeze({
      names: ["The Koi Thief", "Lord Frostorchid"],
      color: "#a855f7", species: "SPRINT",
      flavor: "appreciates the garden loudly, and only when unobserved.",
    }),
    KEEPER: Object.freeze({
      names: ["The Lantern Tender", "Keeper of the Moss"],
      color: "#f59e0b", species: "CAUTIOUS",
      flavor: "rakes the gravel into opinions.",
    }),
    ANOMALY: Object.freeze({
      names: ["The Salaryman", "Tourist of the Thousand Ponds"],
      color: "#38bdf8", species: "SCAVENGER",
      flavor: "wandered out of a spreadsheet and is treating the garden as a team-building retreat.",
    }),
  }),
  VOLCANO: Object.freeze({
    HERO: Object.freeze({
      names: ["The Cinder Warden", "Ember-Marshal Ko"],
      color: "#fb923c", species: "APEX",
      flavor: "reads the mountain's mood before it reads the sky.",
    }),
    VILLAIN: Object.freeze({
      names: ["The Ash Broker", "Scoria"],
      color: "#ef4444", species: "SPRINT",
      flavor: "sells insurance to the mountain. the mountain has not bought.",
    }),
    KEEPER: Object.freeze({
      names: ["The Forge-Keeper", "Old Basalt"],
      color: "#f59e0b", species: "CAUTIOUS",
      flavor: "quenches what should not be quenched.",
    }),
    ANOMALY: Object.freeze({
      names: ["The Swimmer", "Guest from the Cold Sea"],
      color: "#38bdf8", species: "SCAVENGER",
      flavor: "brought floaties. the lava is, by their lights, 'brisk'.",
    }),
  }),
  HALLOWEEN: Object.freeze({
    HERO: Object.freeze({
      names: ["The Lantern Captain", "Marsh the Brave"],
      color: "#fb923c", species: "APEX",
      flavor: "walks the dark side of the street so the light side can sleep.",
    }),
    VILLAIN: Object.freeze({
      names: ["The Candy Collector", "Baron Von Bramble"],
      color: "#a855f7", species: "SCAVENGER",
      flavor: "knows which houses are only spooky on weekdays.",
    }),
    KEEPER: Object.freeze({
      names: ["The Patchwork Caretaker", "Old Fenwick"],
      color: "#84cc16", species: "CAUTIOUS",
      flavor: "re-stuffs the scarecrows; they never thank her.",
    }),
    ANOMALY: Object.freeze({
      names: ["The Mailman", "The Caroler"],
      color: "#38bdf8", species: "SCAVENGER",
      flavor: "deliveries continue. the hours are negotiable.",
    }),
  }),
  ARCTIC: Object.freeze({
    HERO: Object.freeze({
      names: ["The Ice Pilot", "Nanuk of the Long Light"],
      color: "#7dd3fc", species: "APEX",
      flavor: "navigates by cold stars only.",
    }),
    VILLAIN: Object.freeze({
      names: ["The Hollow Blizzard", "Frostbite Fenn"],
      color: "#a855f7", species: "SPRINT",
      flavor: "is never actually where the wind said they were.",
    }),
    KEEPER: Object.freeze({
      names: ["The Igloo Cartographer", "Auntie Siku"],
      color: "#fbbf24", species: "CAUTIOUS",
      flavor: "maps the melt; the map is redrawn by lunch.",
    }),
    ANOMALY: Object.freeze({
      names: ["The Postcard", "Someone's Other Mittens"],
      color: "#f472b6", species: "SCAVENGER",
      flavor: "arrived ahead of themselves, as usual.",
    }),
  }),
  CHRISTMAS: Object.freeze({
    HERO: Object.freeze({
      names: ["The Nutcracker Captain", "Auntie Lumina"],
      color: "#f87171", species: "APEX",
      flavor: "keeps the list, and the list is kind.",
    }),
    VILLAIN: Object.freeze({
      names: ["The Coal Accountant", "Krampus' Intern"],
      color: "#a855f7", species: "SPRINT",
      flavor: "audits the naughty; files under 'work in progress'.",
    }),
    KEEPER: Object.freeze({
      names: ["The Garland Weaver", "Keeper of the Star"],
      color: "#84cc16", species: "CAUTIOUS",
      flavor: "hangs the lights; counts them twice.",
    }),
    ANOMALY: Object.freeze({
      names: ["The Reindeer, Off-Route", "The Eggnog"],
      color: "#38bdf8", species: "SCAVENGER",
      flavor: "off-route, festive, and unbothered.",
    }),
  }),
});

// ---------------------------------------------------------------------------
// Tuning (plain integers — the state machine reads these, tests pin them)
// ---------------------------------------------------------------------------

/** Wander containment around a resident's home (cells). */
export const HOME_RADIUS = 26;
/** Ticks between landmark scans, staggered per resident (bounded cost).
 *  stepResidents runs at the frame cadence (~60 Hz), so 60 ticks ≈ 1 s. */
export const VISIT_CHECK_EVERY = 60;
/** Minimum ticks between two visit milestones for one resident — "notable"
 *  means rare: 10800 ticks ≈ 3 min per resident at the frame cadence. */
export const VISIT_COOLDOWN = 10_800;
/** Per-resident cap on remembered investigated mutation ids (oldest evicted). */
export const INVESTIGATED_CAP = 32;
/** Hard cap on milestones returned per step (one per resident per tick —
 *  a whole-cast shelter episode is the realistic worst case; never truncates
 *  the cast, bounds anything a future cast-size change could add). */
export const MAX_MILESTONES_PER_STEP = 4;
/** Weather that sends sheltering residents home (theme-resolved first).
 *  worm#202: blizzards shelter too — a SNOWSTORM front is major weather. */
export const SHELTER_WEATHER = Object.freeze({ HURRICANE: true, STORM: true, SNOWSTORM: true });
/** Chebyshev radius within which a worm building hit alarms nearby residents (worm#204). */
export const WORM_ALARM_RADIUS = 24;
/** Ticks a resident stays alarmed / scurries for cover after a nearby worm hit. */
export const WORM_PANIC_TICKS = 75;
/** Per-resident cooldown (ticks) between worm-alarm feed milestones. */
export const WORM_ALARM_COOLDOWN = 120;

// ---------------------------------------------------------------------------
// Deterministic RNG (mulberry32 — same pattern as ecosystem.js)
// ---------------------------------------------------------------------------

/** @param {number} a @returns {() => number} */
function mulberry32(a) {
  let s = a | 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * FNV-1a string hash → uint32. Pure 32-bit integer math (no wall clock), so
 * a theme id always maps to the same cast salt.
 * @param {string} s
 */
function themeSalt(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) | 0;
  }
  return h >>> 0;
}

/**
 * Seeded point on a ring around a focus (same construction as ecosystem.js,
 * wider band — homes are addresses, not spawn-ring perches).
 * @param {() => number} rng @param {{x:number,y:number}} focus
 * @param {number} min @param {number} max
 */
function ringSpot(rng, focus, min, max) {
  const angle = rng() * Math.PI * 2;
  const radius = min + rng() * (max - min);
  return {
    x: Math.round(focus.x + Math.cos(angle) * radius),
    y: Math.round(focus.y + Math.sin(angle) * radius),
  };
}

// ---------------------------------------------------------------------------
// Cast
// ---------------------------------------------------------------------------

/**
 * Cast the resident roster for one (seed, theme). One resident per archetype
 * class — the ANOMALY is universal (always cast, theme casts may only skin
 * it). Deterministic: same seed + theme ⇒ identical names, colors, species,
 * homes.
 * @param {number} seed @param {string} themeId @param {{x:number,y:number}} focus
 * @returns {Record<string, any>[]}
 */
export function castResidents(seed, themeId, focus) {
  const rng = mulberry32((seed | 0) ^ themeSalt(String(themeId || "default")));
  const home = focus && Number.isFinite(+focus.x) ? { x: Math.round(+focus.x), y: Math.round(+focus.y) } : { x: 0, y: 0 };
  const casts = THEME_CASTS[String(themeId || "")] || {};
  const out = [];
  for (let i = 0; i < ARCHETYPE_IDS.length; i++) {
    const id = ARCHETYPE_IDS[i];
    const def = ARCHETYPE_REGISTRY[id];
    const over = casts[id] || {};
    const names = Array.isArray(over.names) && over.names.length ? over.names : def.names;
    let speciesId = typeof over.species === "string" && SPECIES_BY_ID[over.species]
      ? over.species
      : SPECIES_IDS[Math.floor(rng() * SPECIES_IDS.length) % SPECIES_IDS.length];
    const species = SPECIES_BY_ID[speciesId] || SPECIES_BY_ID[SPECIES_IDS[0]];
    const h = ringSpot(rng, home, 5, 16);
    out.push({
      id: i,
      name: names[Math.floor(rng() * names.length) % names.length],
      archetype: id,
      species: species.id,
      brainVariant: species.brainVariant,
      color: typeof over.color === "string" && over.color ? over.color : def.color,
      flavor: typeof over.flavor === "string" && over.flavor ? over.flavor : def.flavor,
      home: { x: h.x, y: h.y },
      pos: { x: h.x, y: h.y },
      dirIdx: Math.floor(rng() * 4) % 4,
      state: "IDLE",
      mood: "CALM",
      moodTicks: 0,
      acc: 0,
      stateTicks: 0,
      sheltered: false, // episode latch: true while sheltering this storm
      lastVisitTick: -1e9,
      visited: 0,
      investigated: {}, // mutation id → 1 (insertion-ordered, bounded)
      target: null,
      targetKind: null, // "home" | "construct" | "landmark"
      targetEntryId: null,
      targetSlot: null, // {sx, sy} for construct targets (arrival detail)
      landmarkId: null, // landmark blueprint id for visit targets
      speedMul: species.speedMul,
    });
  }
  return out;
}

/** High-water seq of a ledger log (residents only react to NEW mutations). */
function ledgerHighWater(ledger) {
  const entries = ledger && typeof ledger.list === "function" ? ledger.list() : [];
  let high = 0;
  for (const m of entries) {
    const seq = m && Number.isFinite(+m.seq) ? Math.floor(+m.seq) : 0;
    if (seq > high) high = seq;
  }
  return high;
}

/**
 * Create the resident driver for one world. The cast persists per (seed,
 * theme): the same world always regenerates the same residents. Residents
 * survive runs (like the ecosystem) — only a new seed / theme re-casts.
 *
 * @param {{ seed?: number, themeId?: string, focus?: {x:number,y:number},
 *           ledger?: { list?: () => any[] } | null }} opts
 * @returns {Record<string, any>} residents driver (hold this; step it)
 */
export function createResidents(opts = {}) {
  const seed = Number.isFinite(+opts.seed) ? Math.floor(+opts.seed) : 0;
  const themeId = typeof opts.themeId === "string" ? opts.themeId : "default";
  return {
    seed,
    themeId,
    tick: 0,
    seenSeq: ledgerHighWater(opts.ledger),
    // Persistent routine RNG: one stream for the whole world (wander turns,
    // rest rolls) — recreated only on a re-cast, so the timeline is a pure
    // function of (seed, theme, tick sequence).
    rng: mulberry32((seed | 0) ^ themeSalt(themeId) ^ 0x524553),
    residents: castResidents(seed, themeId, opts.focus),
  };
}

/**
 * Arrival milestones for a freshly cast roster (game.js appends these once
 * per world creation — NOT per tick, so theme re-skins never spam the feed).
 * Pure: reads the roster, mutates nothing.
 * @param {Record<string, any>} res
 * @returns {{ residentId: number, name: string, archetype: string, milestone: string, x: number, y: number, detail: string }[]}
 */
export function residentArrivals(res) {
  if (!res || !Array.isArray(res.residents)) return [];
  return res.residents.map((r) => ({
    residentId: r.id,
    name: r.name,
    archetype: r.archetype,
    milestone: "ARRIVED",
    x: r.home.x,
    y: r.home.y,
    detail: `takes up residence in the district`,
  }));
}

// ---------------------------------------------------------------------------
// Landmark scan (visit targets)
// ---------------------------------------------------------------------------

/**
 * Nearest landmark slot to (x, y) within `radius` CELLS, or null. Mirrors
 * architecture.js nearestStructureSlot's scan/tiebreak (nearest first, then
 * lowest slot coords — the scan order makes ties resolve deterministically).
 * Procedural landmarks only; authored downtown cores are addressed by
 * placedAt and are out of scope for visit targeting.
 *
 * @param {number} seed @param {object} arch resolved spec
 * @param {number} x @param {number} y @param {number} radius cells
 * @returns {{ sx: number, sy: number, plan: Record<string, any>, dist: number } | null}
 */
export function nearestLandmarkSlot(seed, arch, x, y, radius) {
  const a = arch || defaultArchitecture();
  const S = Math.max(1, a.slot | 0);
  const r = Math.max(0, Math.min(Math.floor(+radius) || 0, 96));
  const rs = Math.max(1, Math.ceil(r / S));
  const cxs = Math.floor(x / S);
  const cys = Math.floor(y / S);
  let best = null;
  let bestDist = Infinity;
  for (let sx = cxs - rs; sx <= cxs + rs; sx++) {
    for (let sy = cys - rs; sy <= cys + rs; sy++) {
      const plan = slotPlan(seed, sx, sy, a);
      if (!plan || !plan.isLandmark) continue;
      // Chebyshev-ish distance from (x, y) to the footprint rectangle.
      const dx = x < plan.ax ? plan.ax - x : x >= plan.ax + plan.fw ? x - (plan.ax + plan.fw - 1) : 0;
      const dy = y < plan.ay ? plan.ay - y : y >= plan.ay + plan.fh ? y - (plan.ay + plan.fh - 1) : 0;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      if (d < bestDist) {
        bestDist = d;
        best = { sx, sy, plan, dist: d };
      }
    }
  }
  return best;
}

/** Footprint-rectangle center cell of a structure/landmark plan. */
function planCenter(plan) {
  return {
    x: plan.ax + (plan.fw >> 1),
    y: plan.ay + (plan.fh >> 1),
  };
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

/** DIRS kept local to keep this module dependency-light (data.js owns the canonical set). */
const DIRS = Object.freeze([[1, 0], [0, 1], [-1, 0], [0, -1]]);

/**
 * One greedy axis step toward the resident's target (or a wander step when
 * there is no target). Returns true when the target was reached this step.
 * @param {Record<string, any>} r @param {() => number} rng
 */
function stepToward(r, rng) {
  if (!r.target) {
    // Wander: keep the heading most of the time, turn sometimes — seeded.
    const roll = rng();
    if (roll < 0.35) r.dirIdx = (r.dirIdx + (roll < 0.175 ? 1 : 3)) % 4;
    const d = DIRS[r.dirIdx];
    r.pos.x += d[0];
    r.pos.y += d[1];
    return false;
  }
  const dx = r.target.x - r.pos.x;
  const dy = r.target.y - r.pos.y;
  if (dx === 0 && dy === 0) return true;
  if (Math.abs(dx) >= Math.abs(dy)) {
    r.pos.x += dx > 0 ? 1 : -1;
    r.dirIdx = dx > 0 ? 0 : 2;
  } else {
    r.pos.y += dy > 0 ? 1 : -1;
    r.dirIdx = dy > 0 ? 1 : 3;
  }
  return r.pos.x === r.target.x && r.pos.y === r.target.y;
}

/**
 * Advance the resident roster one tick. Priority ladder per move-step:
 *   SHELTER (storm, theme-resolved) > INVESTIGATE (ledger CONSTRUCT)
 *   > VISIT (nearest landmark, staggered scan) > IDLE/WANDER (containment).
 *
 * Returns feed-ready milestones (≤ MAX_MILESTONES_PER_STEP, resident-id
 * order): game.js appends them to the chronicle as RESIDENT_MILESTONE events,
 * which the Living World Feed (#109) renders with click-to-focus for free.
 *
 * @param {Record<string, any>} res  driver from createResidents
 * @param {{ seed?: number, themeId?: string, weather?: string,
 *           arch?: object, ledger?: { list?: () => any[], slotState?: Function } | null,
 *           focus?: {x:number,y:number} | null,
 *           wormHit?: { x: number, y: number, large?: boolean, authored?: boolean } | null }} ctx
 * @returns {{ residentId: number, name: string, archetype: string, milestone: string, x: number, y: number, detail: string }[]}
 */
export function stepResidents(res, ctx = {}) {
  if (!res || !Array.isArray(res.residents)) return [];
  const seed = Number.isFinite(+ctx.seed) ? Math.floor(+ctx.seed) : res.seed;
  const themeId = typeof ctx.themeId === "string" ? ctx.themeId : res.themeId;
  // World/theme change ⇒ re-cast (same construction as weatherCoats resync).
  if (seed !== res.seed || themeId !== res.themeId) {
    res.seed = seed;
    res.themeId = themeId;
    res.tick = 0;
    res.seenSeq = ledgerHighWater(ctx.ledger);
    res.rng = mulberry32((seed | 0) ^ themeSalt(themeId) ^ 0x524553);
    res.residents = castResidents(seed, themeId, ctx.focus);
  }

  const arch = ctx.arch || defaultArchitecture();
  const ledger = ctx.ledger && typeof ctx.ledger.list === "function" ? ctx.ledger : null;
  const weather = resolveThemeWeather(themeId, typeof ctx.weather === "string" ? ctx.weather : "CLEAR");
  const shelterWeather = !!SHELTER_WEATHER[weather];
  const rng = res.rng; // persistent routine stream (recreated on re-cast)
  res.tick = (res.tick + 1) | 0;

  // New ledger CONSTRUCT entries since the last high-water mark (bounded:
  // the ledger caps at 512; residents only ever look forward).
  const newConstructs = [];
  if (ledger) {
    const entries = ledger.list();
    let high = res.seenSeq;
    for (const m of entries) {
      const seq = m && Number.isFinite(+m.seq) ? Math.floor(+m.seq) : 0;
      if (seq > high) high = seq;
      if (m && m.kind === "CONSTRUCT" && seq > res.seenSeq) newConstructs.push(m);
    }
    res.seenSeq = high;
  }

  const milestones = [];
  const wormHit = ctx.wormHit && Number.isFinite(ctx.wormHit.x) && Number.isFinite(ctx.wormHit.y)
    ? ctx.wormHit : null;

  for (const r of res.residents) {
    const def = ARCHETYPE_REGISTRY[r.archetype] || ARCHETYPE_REGISTRY.HERO;
    let arrivedKind = null;

    // -- worm building-contact alarm (worm#204): nearby residents panic /
    //    show concern when the main worm scrapes or damages a building.
    if (wormHit && Math.max(Math.abs(r.pos.x - wormHit.x), Math.abs(r.pos.y - wormHit.y)) <= WORM_ALARM_RADIUS) {
      const lastAlarm = Number.isFinite(r.lastWormAlarmTick) ? r.lastWormAlarmTick : -WORM_ALARM_COOLDOWN;
      if (def.shelter) {
        r.mood = "ALARMED";
        r.moodTicks = WORM_PANIC_TICKS;
        r.panicTicks = WORM_PANIC_TICKS;
        if (res.tick - lastAlarm >= WORM_ALARM_COOLDOWN) {
          r.lastWormAlarmTick = res.tick;
          const detail = wormHit.large
            ? "scrambles for cover as the worm damages a nearby tower"
            : "flinches as the worm scrapes a nearby building";
          milestones.push(milestone(r, "SHELTERED", detail));
        }
      } else {
        // ANOMALY doesn't shelter — watches the worm's destruction with fascination.
        r.mood = "CURIOUS";
        r.moodTicks = WORM_PANIC_TICKS;
      }
    }
    if (r.panicTicks > 0) r.panicTicks--;

    // -- movement cadence (species speedMul, fractional accumulator) --------
    r.acc += r.speedMul;
    while (r.acc >= 1) {
      r.acc -= 1;
      arrivedKind = decideAndStep(res, r, def, ctx, arch, ledger, weather, shelterWeather, newConstructs, rng, milestones);
      r.stateTicks++;
      if (arrivedKind) break; // one milestone event per tick per resident (cap below)
    }

    // -- mood (derived, deterministic; timed moods decay via moodTicks) -----
    if (r.state === "SHELTER" || r.panicTicks > 0) r.mood = "ALARMED";
    else if (r.state === "INVESTIGATE" || r.state === "VISIT") r.mood = "CURIOUS";
    else if (r.moodTicks <= 0) r.mood = "CALM";
    if (shelterWeather && !def.shelter) {
      r.mood = "DELIGHTED"; // the ANOMALY's favourite weather
      r.moodTicks = 60;     // refreshes while the storm lasts, decays ~1 s after
    }
    if (r.moodTicks > 0) {
      r.moodTicks--;
      if (r.moodTicks === 0 && (r.mood === "DELIGHTED" || r.mood === "ALARMED" || r.mood === "CURIOUS")) {
        r.mood = "CALM";
      }
    }
  }

  return milestones.slice(0, MAX_MILESTONES_PER_STEP);
}

/**
 * One move-step of the priority ladder. Mutates the resident in place and
 * may push a milestone. Returns the milestone kind when this step completed
 * an arrival worth logging (null otherwise).
 */
function decideAndStep(res, r, def, ctx, arch, ledger, weather, shelterWeather, newConstructs, rng, milestones) {
  const atHome = r.pos.x === r.home.x && r.pos.y === r.home.y;

  // 1) SHELTER — storms send sheltering residents home (theme-resolved:
  //    GARDEN/VOLCANO never see HURRICANE, so they never shelter from it).
  if (shelterWeather && def.shelter) {
    if (atHome && !r.sheltered) {
      r.sheltered = true;
      r.state = "SHELTER";
      r.target = null;
      r.targetKind = null;
      r.targetEntryId = null;
      r.targetSlot = null;
      r.landmarkId = null;
      r.mood = "ALARMED";
      milestones.push(milestone(r, "SHELTERED", `was already home when the ${weather.toLowerCase()} sounded`));
      return "SHELTERED";
    }
    if (!atHome) {
      r.state = "SHELTER";
      r.target = { x: r.home.x, y: r.home.y };
      r.targetKind = "home";
      r.mood = "ALARMED";
      if (stepToward(r, rng)) {
        r.sheltered = true;
        r.state = "SHELTER";
        milestones.push(milestone(r, "SHELTERED", `shelters at home from the ${weather.toLowerCase()}`));
        return "SHELTERED";
      }
      return null;
    }
    // atHome && sheltered: ride it out.
    r.state = "SHELTER";
    r.target = null;
    r.targetKind = null;
    return null;
  }
  // Storm cleared ⇒ close the episode (a later storm is a new episode).
  if (r.sheltered) {
    r.sheltered = false;
    r.state = "IDLE";
    r.target = null;
    r.targetKind = null;
  }
  if (r.state === "SHELTER") r.state = "IDLE";

  // 1b) WORM PANIC — brief scurry home when the main worm damages a nearby
  //     building (worm#204); expires automatically when panicTicks reaches 0.
  if (r.panicTicks > 0 && def.shelter) {
    r.state = "SHELTER";
    r.mood = "ALARMED";
    if (!atHome) {
      r.target = { x: r.home.x, y: r.home.y };
      r.targetKind = "home";
      stepToward(r, rng);
    } else {
      r.target = null;
      r.targetKind = null;
    }
    return null;
  }

  // 2) INVESTIGATE — a newly constructed building within the archetype's
  //    nosy radius, not yet investigated by THIS resident.
  if (r.state !== "INVESTIGATE" && newConstructs.length) {
    let best = null;
    let bestDist = Infinity;
    for (const m of newConstructs) {
      if (!m || typeof m.id !== "string" || r.investigated[m.id]) continue;
      const sx = Math.floor((+m.sx || 0));
      const sy = Math.floor((+m.sy || 0));
      const cx = sx * arch.slot + (arch.slot >> 1);
      const cy = sy * arch.slot + (arch.slot >> 1);
      const d = Math.max(Math.abs(cx - r.pos.x), Math.abs(cy - r.pos.y));
      if (d <= def.investigateRadius && d < bestDist) {
        bestDist = d;
        best = m;
      }
    }
    if (best) {
      const target = constructTarget(ctx, arch, best, res.seed);
      r.state = "INVESTIGATE";
      r.target = target;
      r.targetKind = "construct";
      r.targetEntryId = best.id;
      r.targetSlot = { sx: Math.floor(+best.sx || 0), sy: Math.floor(+best.sy || 0) };
      r.landmarkId = null;
      r.mood = "CURIOUS";
    }
  }
  if (r.state === "INVESTIGATE") {
    if (!r.target) {
      r.state = "IDLE"; // target vanished (should not happen — defensive)
    } else if (stepToward(r, rng)) {
      const built = investigationDetail(ctx, arch, r.targetSlot, res.seed);
      r.mood = "DELIGHTED";
      r.moodTicks = 300; // ~5 s at the frame cadence — readable, then decays
      milestones.push(milestone(r, "INVESTIGATED", built));
      markInvestigated(r, r.targetEntryId);
      r.target = null;
      r.targetKind = null;
      r.targetEntryId = null;
      r.targetSlot = null;
      r.state = "IDLE";
      return "INVESTIGATED";
    }
    return null;
  }

  // 3) VISIT — staggered landmark scan (bounded cost), cooldown-gated.
  if (r.state !== "VISIT" && (res.tick + r.id * 7) % VISIT_CHECK_EVERY === 0
      && res.tick - r.lastVisitTick >= VISIT_COOLDOWN) {
    const lm = nearestLandmarkSlot(res.seed, arch, r.pos.x, r.pos.y, def.visitRadius);
    if (lm) {
      const c = planCenter(lm.plan);
      r.state = "VISIT";
      r.target = { x: c.x, y: c.y };
      r.targetKind = "landmark";
      r.landmarkId = lm.plan.id;
      r.mood = "CURIOUS";
    }
  }
  if (r.state === "VISIT") {
    if (!r.target) {
      r.state = "IDLE";
    } else if (stepToward(r, rng)) {
      r.visited++;
      r.lastVisitTick = res.tick;
      r.mood = "DELIGHTED";
      r.moodTicks = 300;
      milestones.push(milestone(r, "VISITED", `makes the pilgrimage to the ${r.landmarkId || "landmark"}`));
      r.target = null;
      r.targetKind = null;
      r.landmarkId = null;
      r.state = "IDLE";
      return "VISITED";
    }
    return null;
  }

  // 4) IDLE / WANDER — containment around home; occasional homing.
  if (atHome) {
    r.state = "IDLE";
    r.target = null;
    r.targetKind = null;
    if (rng() < 0.35) return null; // rest at home this step
  }
  const homeDist = Math.max(Math.abs(r.pos.x - r.home.x), Math.abs(r.pos.y - r.home.y));
  if (homeDist > HOME_RADIUS) {
    r.state = "WANDER";
    r.target = { x: r.home.x, y: r.home.y };
    r.targetKind = "home";
    if (stepToward(r, rng)) {
      r.target = null;
      r.targetKind = null;
      r.state = "IDLE";
    }
    return null;
  }
  r.state = "WANDER";
  r.target = null;
  r.targetKind = null;
  stepToward(r, rng);
  return null;
}

/** Footprint center of a ledger CONSTRUCT slot's current structure (or the slot center). */
function constructTarget(ctx, arch, entry, seed) {
  const sx = Math.floor(+entry.sx || 0);
  const sy = Math.floor(+entry.sy || 0);
  const st = ctx.ledger && typeof ctx.ledger.slotState === "function"
    ? ctx.ledger.slotState(seed, arch, sx, sy)
    : null;
  const structure = st && st.structure;
  if (structure && Number.isFinite(+structure.ax)) {
    return { x: structure.ax + (structure.fw >> 1), y: structure.ay + (structure.fh >> 1) };
  }
  return { x: sx * arch.slot + (arch.slot >> 1), y: sy * arch.slot + (arch.slot >> 1) };
}

/**
 * Milestone detail for an investigation arrival: the structure still stands
 * (name it) or it collapsed before the resident got there (empty lot).
 */
function investigationDetail(ctx, arch, slot, seed) {
  const st = ctx.ledger && typeof ctx.ledger.slotState === "function" && slot
    ? ctx.ledger.slotState(seed, arch, slot.sx, slot.sy)
    : null;
  const structure = st && st.structure;
  return structure && typeof structure.id === "string" && structure.id
    ? `investigates the freshly built ${structure.id}`
    : "finds an empty lot where something once stood";
}

/** Bounded, insertion-ordered investigated set (oldest ids evicted first). */
function markInvestigated(r, entryId) {
  if (typeof entryId !== "string" || !entryId) return;
  r.investigated[entryId] = 1;
  const keys = Object.keys(r.investigated);
  while (keys.length > INVESTIGATED_CAP) {
    delete r.investigated[keys.shift()];
  }
}

/** Feed-ready milestone record. */
function milestone(r, kind, detail) {
  return {
    residentId: r.id,
    name: r.name,
    archetype: r.archetype,
    milestone: kind,
    x: Math.round(r.pos.x),
    y: Math.round(r.pos.y),
    detail,
  };
}

// ---------------------------------------------------------------------------
// Probe summary
// ---------------------------------------------------------------------------

/**
 * Probe/debug snapshot of the resident roster (window.__residents()).
 * @param {Record<string, any>} res
 */
export function residentSummary(res) {
  if (!res) return null;
  return {
    seed: res.seed,
    theme: res.themeId,
    tick: res.tick,
    residents: (res.residents || []).map((r) => ({
      id: r.id,
      name: r.name,
      archetype: r.archetype,
      species: r.species,
      brainVariant: r.brainVariant,
      state: r.state,
      mood: r.mood,
      pos: { x: r.pos.x, y: r.pos.y },
      home: { x: r.home.x, y: r.home.y },
      visited: r.visited,
      investigated: Object.keys(r.investigated || {}).length,
      sheltered: !!r.sheltered,
    })),
  };
}
