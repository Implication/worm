// Named NPC residents: deterministic cast, routine state machine, and continuous pedestrian motion.

import { resolveThemeWeather } from "./data.js";
import { slotPlan, defaultArchitecture } from "./architecture.js";
import { SPECIES_BY_ID, SPECIES_IDS } from "./species.js";
import { createOccupancy } from "./resident-occupancy.js";

export const ARCHETYPE_IDS = Object.freeze(["HERO", "VILLAIN", "KEEPER", "ANOMALY"]);
export const MILESTONE_KINDS = Object.freeze(["ARRIVED", "SHELTERED", "INVESTIGATED", "VISITED"]);
export const RESIDENT_STATES = Object.freeze(["IDLE", "WANDER", "SHELTER", "INVESTIGATE", "VISIT"]);
export const RESIDENT_MOODS = Object.freeze(["CALM", "CURIOUS", "ALARMED", "DELIGHTED"]);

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

export const HOME_RADIUS = 26;
// Wall-clock walk speed (cells/s) so residents stroll independently of worm tick speed.
export const RESIDENT_WALK_CELLS_PER_SEC = 1.2;
export const RESIDENT_MAX_STEP_SEC = 0.25;
export const VISIT_CHECK_EVERY = 60;
export const VISIT_COOLDOWN = 10_800;
export const INVESTIGATED_CAP = 32;
export const MAX_MILESTONES_PER_STEP = 4;
export const SHELTER_WEATHER = Object.freeze({ HURRICANE: true, STORM: true, SNOWSTORM: true });
export const WORM_ALARM_RADIUS = 24;
export const WORM_PANIC_TICKS = 75;
export const WORM_ALARM_COOLDOWN = 120;

function mulberry32(a) {
  let s = a | 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function themeSalt(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) | 0;
  }
  return h >>> 0;
}

function ringSpot(rng, focus, min, max) {
  const angle = rng() * Math.PI * 2;
  const radius = min + rng() * (max - min);
  return {
    x: Math.round(focus.x + Math.cos(angle) * radius),
    y: Math.round(focus.y + Math.sin(angle) * radius),
  };
}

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
      fx: h.x, fy: h.y,
      yaw: 0, lastYaw: 0, lastFx: h.x, lastFy: h.y,
      moving: false,
      evacuating: false,
      stepTarget: null,
      dirIdx: Math.floor(rng() * 4) % 4,
      state: "IDLE",
      mood: "CALM",
      moodTicks: 0,
      acc: 0,
      stateTicks: 0,
      sheltered: false,
      lastVisitTick: -1e9,
      visited: 0,
      investigated: {},
      target: null,
      targetKind: null,
      targetEntryId: null,
      targetSlot: null,
      landmarkId: null,
      speedMul: species.speedMul,
    });
  }
  return out;
}

function ledgerHighWater(ledger) {
  const entries = ledger && typeof ledger.list === "function" ? ledger.list() : [];
  let high = 0;
  for (const m of entries) {
    const seq = m && Number.isFinite(+m.seq) ? Math.floor(+m.seq) : 0;
    if (seq > high) high = seq;
  }
  return high;
}

export function createResidents(opts = {}) {
  const seed = Number.isFinite(+opts.seed) ? Math.floor(+opts.seed) : 0;
  const themeId = typeof opts.themeId === "string" ? opts.themeId : "default";
  return {
    seed,
    themeId,
    tick: 0,
    lastMoveMs: null,
    seenSeq: ledgerHighWater(opts.ledger),
    rng: mulberry32((seed | 0) ^ themeSalt(themeId) ^ 0x524553),
    residents: castResidents(seed, themeId, opts.focus),
  };
}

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

function planCenter(plan) {
  return {
    x: plan.ax + (plan.fw >> 1),
    y: plan.ay + (plan.fh >> 1),
  };
}

const DIRS = Object.freeze([[1, 0], [0, 1], [-1, 0], [0, -1]]);
const DIR_YAW = Object.freeze(DIRS.map((d) => Math.atan2(d[0], d[1])));
export const RESIDENT_MAX_TURN_RATE = Math.PI * 0.9;
const POS_SNAP_EPS = 0.02;

function angleDelta(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// Resolve a blocked destination to the nearest free cell touching the blocked region.
function resolveTarget(occ, cell) {
  if (!occ || !cell) return cell;
  const cx = Math.floor(+cell.x);
  const cy = Math.floor(+cell.y);
  if (!occ.blocked(cx, cy)) return { x: cx, y: cy };
  for (let r = 1; r <= 8; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (occ.blocked(x, y)) continue;
        if (DIRS.some(([ux, uy]) => occ.blocked(x + ux, y + uy))) return { x, y };
      }
    }
  }
  return { x: cx, y: cy };
}

function stepToward(r, rng, occ = null) {
  if (occ && occ.blocked(r.pos.x, r.pos.y)) {
    const from = { x: r.pos.x, y: r.pos.y };
    const out = occ.nearestFreeStep ? occ.nearestFreeStep(from.x, from.y) : null;
    if (!out) return false;
    r.pos.x = out.x;
    r.pos.y = out.y;
    const di = DIRS.findIndex(([dx, dy]) => from.x + dx === out.x && from.y + dy === out.y);
    if (di >= 0) r.dirIdx = di;
    r.evacuating = true;
    r.stepTarget = { x: out.x, y: out.y };
    return false;
  }
  r.evacuating = false;
  if (!r.target) {
    const roll = rng();
    if (roll < 0.35) r.dirIdx = (r.dirIdx + (roll < 0.175 ? 1 : 3)) % 4;
    if (occ) {
      let tries = 0;
      while (tries++ < 4
          && occ.blocked(r.pos.x + DIRS[r.dirIdx % 4][0], r.pos.y + DIRS[r.dirIdx % 4][1])) {
        r.dirIdx = (r.dirIdx + 1) % 4;
      }
      if (occ.blocked(r.pos.x + DIRS[r.dirIdx % 4][0], r.pos.y + DIRS[r.dirIdx % 4][1])) {
        return false;
      }
    }
    const d = DIRS[r.dirIdx % 4];
    r.pos.x += d[0];
    r.pos.y += d[1];
    return false;
  }
  if (occ && occ.blocked(r.target.x, r.target.y)) {
    const post = resolveTarget(occ, r.target);
    if (post) {
      r.target = post;
      r.stepTarget = { x: post.x, y: post.y };
    }
  }
  const dx = r.target.x - r.pos.x;
  const dy = r.target.y - r.pos.y;
  if (dx === 0 && dy === 0) return true;
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const preferX = Math.abs(dx) >= Math.abs(dy);
  const take = (useX) => {
    const nx = useX ? r.pos.x + stepX : r.pos.x;
    const ny = useX ? r.pos.y : r.pos.y + stepY;
    if (occ && occ.blocked(nx, ny)) return false;
    r.pos.x = nx;
    r.pos.y = ny;
    r.dirIdx = useX ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3);
    return true;
  };
  if (!take(preferX)) take(!preferX);
  return r.pos.x === r.target.x && r.pos.y === r.target.y;
}

// Integrate continuous render position toward the committed logical cell (not r.target)
// so motion only traverses occupancy-validated cells and never consumes rng.
function integrateMotion(r, dtSec) {
  const goal = { x: r.pos.x, y: r.pos.y };
  r.stepTarget = goal;
  const dx = goal.x - r.fx;
  const dy = goal.y - r.fy;
  const dist = Math.hypot(dx, dy);
  const budget = dtSec * RESIDENT_WALK_CELLS_PER_SEC;
  if (dist <= budget) {
    r.fx = goal.x;
    r.fy = goal.y;
    r.moving = false;
  } else if (dist > 1e-6) {
    r.fx += (dx / dist) * budget;
    r.fy += (dy / dist) * budget;
    r.moving = true;
  } else {
    r.moving = false;
  }
  // Do not snap-to-cell on >0.5 lag: chasing smoothly avoids visible blink on each step.
  if (!Number.isFinite(r.fx) || !Number.isFinite(r.fy)) {
    r.fx = r.pos.x;
    r.fy = r.pos.y;
  }
  if (r.moving) {
    const wantYaw = Math.atan2(r.fx - r.lastFx, r.fy - r.lastFy);
    if (Number.isFinite(wantYaw) && Math.abs(r.fx - r.lastFx) + Math.abs(r.fy - r.lastFy) > 1e-9) {
      const d = angleDelta(r.yaw, wantYaw);
      const maxTurn = RESIDENT_MAX_TURN_RATE * Math.max(dtSec, 1e-4);
      r.yaw += Math.max(-maxTurn, Math.min(maxTurn, d));
    }
  } else if (!Number.isFinite(r.yaw)) {
    r.yaw = DIR_YAW[r.dirIdx % 4];
  }
  r.lastFx = r.fx;
  r.lastFy = r.fy;
}

// Priority ladder per move-step: SHELTER > INVESTIGATE > VISIT > IDLE/WANDER.
export function stepResidents(res, ctx = {}) {
  if (!res || !Array.isArray(res.residents)) return [];
  const seed = Number.isFinite(+ctx.seed) ? Math.floor(+ctx.seed) : res.seed;
  const themeId = typeof ctx.themeId === "string" ? ctx.themeId : res.themeId;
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
  const rng = res.rng;
  res.tick = (res.tick + 1) | 0;

  // Without ctx.nowMs, fall back to 1-move-per-tick cadence for deterministic unit tests.
  const nowMs = Number.isFinite(+ctx.nowMs) ? +ctx.nowMs : null;
  let moveUnits = 1;
  if (nowMs !== null) {
    const prev = Number.isFinite(res.lastMoveMs) ? res.lastMoveMs : nowMs;
    const dt = Math.min(RESIDENT_MAX_STEP_SEC, Math.max(0, (nowMs - prev) / 1000));
    res.lastMoveMs = nowMs;
    moveUnits = dt * RESIDENT_WALK_CELLS_PER_SEC;
  } else {
    res.lastMoveMs = null;
  }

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

  const occ = createOccupancy({
    seed, chron: ctx.chron || null, obstacles: ctx.obstacles || null,
    arch, ledger, sandbox: !!ctx.sandbox, wormBody: ctx.wormBody || null,
  });
  const dtSec = nowMs !== null ? Math.min(RESIDENT_MAX_STEP_SEC, moveUnits / RESIDENT_WALK_CELLS_PER_SEC) : 1;

  for (const r of res.residents) {
    const def = ARCHETYPE_REGISTRY[r.archetype] || ARCHETYPE_REGISTRY.HERO;
    let arrivedKind = null;

    r.evacuating = !!(occ && (occ.blocked(r.pos.x, r.pos.y) || occ.blocked(r.fx, r.fy)));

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
        r.mood = "CURIOUS";
        r.moodTicks = WORM_PANIC_TICKS;
      }
    }
    if (r.panicTicks > 0) r.panicTicks--;

    r.acc += moveUnits * r.speedMul;
    while (r.acc >= 1) {
      r.acc -= 1;
      arrivedKind = decideAndStep(res, r, def, ctx, arch, ledger, weather, shelterWeather, newConstructs, rng, occ, milestones);
      r.stateTicks++;
      if (arrivedKind) break;
    }
    integrateMotion(r, dtSec);
    r.evacuating = !!(occ && (occ.blocked(r.pos.x, r.pos.y) || occ.blocked(r.fx, r.fy)));

    if (r.state === "SHELTER" || r.panicTicks > 0) r.mood = "ALARMED";
    else if (r.state === "INVESTIGATE" || r.state === "VISIT") r.mood = "CURIOUS";
    else if (r.moodTicks <= 0) r.mood = "CALM";
    if (shelterWeather && !def.shelter) {
      r.mood = "DELIGHTED";
      r.moodTicks = 60;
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

function decideAndStep(res, r, def, ctx, arch, ledger, weather, shelterWeather, newConstructs, rng, occ, milestones) {
  const atHome = r.pos.x === r.home.x && r.pos.y === r.home.y;
  function commitStep() {
    if (r.target) {
      r.stepTarget = { x: r.target.x, y: r.target.y };
    } else {
      const d = DIRS[r.dirIdx % 4];
      r.stepTarget = { x: r.pos.x + d[0], y: r.pos.y + d[1] };
    }
  }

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
      commitStep();
      if (stepToward(r, rng, occ)) {
        r.sheltered = true;
        r.state = "SHELTER";
        r.stepTarget = { x: r.home.x, y: r.home.y };
        milestones.push(milestone(r, "SHELTERED", `shelters at home from the ${weather.toLowerCase()}`));
        return "SHELTERED";
      }
      return null;
    }
    r.state = "SHELTER";
    r.target = null;
    r.targetKind = null;
    return null;
  }
  if (r.sheltered) {
    r.sheltered = false;
    r.state = "IDLE";
    r.target = null;
    r.targetKind = null;
  }
  if (r.state === "SHELTER") r.state = "IDLE";

  if (r.panicTicks > 0 && def.shelter) {
    r.state = "SHELTER";
    r.mood = "ALARMED";
    if (!atHome) {
      r.target = { x: r.home.x, y: r.home.y };
      r.targetKind = "home";
      commitStep();
      stepToward(r, rng, occ);
    } else {
      r.target = null;
      r.targetKind = null;
      r.stepTarget = { x: r.pos.x, y: r.pos.y };
    }
    return null;
  }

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
      r.state = "IDLE";
    } else if (commitStep(), stepToward(r, rng, occ)) {
      const built = investigationDetail(ctx, arch, r.targetSlot, res.seed);
      r.mood = "DELIGHTED";
      r.moodTicks = 300;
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
    } else if (commitStep(), stepToward(r, rng, occ)) {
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

  if (atHome) {
    r.state = "IDLE";
    r.target = null;
    r.targetKind = null;
    if (rng() < 0.35) return null;
  }
  const homeDist = Math.max(Math.abs(r.pos.x - r.home.x), Math.abs(r.pos.y - r.home.y));
  if (homeDist > HOME_RADIUS) {
    r.state = "WANDER";
    r.target = { x: r.home.x, y: r.home.y };
    r.targetKind = "home";
    commitStep();
    if (stepToward(r, rng, occ)) {
      r.target = null;
      r.targetKind = null;
      r.state = "IDLE";
      r.stepTarget = { x: r.pos.x, y: r.pos.y };
    }
    return null;
  }
  r.state = "WANDER";
  r.target = null;
  r.targetKind = null;
  commitStep();
  stepToward(r, rng, occ);
  return null;
}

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

function investigationDetail(ctx, arch, slot, seed) {
  const st = ctx.ledger && typeof ctx.ledger.slotState === "function" && slot
    ? ctx.ledger.slotState(seed, arch, slot.sx, slot.sy)
    : null;
  const structure = st && st.structure;
  return structure && typeof structure.id === "string" && structure.id
    ? `investigates the freshly built ${structure.id}`
    : "finds an empty lot where something once stood";
}

function markInvestigated(r, entryId) {
  if (typeof entryId !== "string" || !entryId) return;
  r.investigated[entryId] = 1;
  const keys = Object.keys(r.investigated);
  while (keys.length > INVESTIGATED_CAP) {
    delete r.investigated[keys.shift()];
  }
}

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
      fx: Number.isFinite(r.fx) ? +r.fx.toFixed(3) : r.pos.x,
      fy: Number.isFinite(r.fy) ? +r.fy.toFixed(3) : r.pos.y,
      yaw: Number.isFinite(r.yaw) ? +r.yaw.toFixed(3) : 0,
      moving: !!r.moving,
      home: { x: r.home.x, y: r.home.y },
      visited: r.visited,
      investigated: Object.keys(r.investigated || {}).length,
      sheltered: !!r.sheltered,
    })),
  };
}
