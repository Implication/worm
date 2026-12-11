//! Headless in-cluster world simulation (worm#65).
//!
//! One lightweight autonomous world per theme/seed, advanced **lazily on HTTP
//! traffic** (`delta_ticks = clamp((now - last_tick) / TICK_MS, 0, cap)`) so
//! idle pods burn zero CPU yet a world that nobody watched for an hour wakes
//! up exactly where a 24/7 loop would have left it. The whole state — worms,
//! food, district maturity, monuments and a bounded chronicle — serializes to
//! one JSON checkpoint per world, persisted to the Spin default key-value
//! store so history survives Argo pod rolls.
//!
//! Everything in here is pure `std` (no WASI imports): the terrain hash is a
//! 1:1 port of `ui/src/sandbox.js` pinned by `ui/test/hash-parity.json`
//! (checked on both sides in CI), the worms run the same `brains::step` MLP
//! on the same 8-sensor contract as `ui/src/game.js`, movement keeps the
//! sandbox phase-through rules, and the wedge detector is a port of
//! `ui/src/stuck-guard.js` (chronicle events instead of the training corpus).
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::brains;

/// Checkpoint schema version. Bump on any incompatible state-shape change;
/// `World::from_checkpoint` rejects others so a stale blob degrades to a
/// fresh world instead of a parse panic.
pub const CHECKPOINT_VERSION: u8 = 1;

// ---------------------------------------------------------------------------
// Terrain — exact parity with ui/src/sandbox.js (pinned by hash-parity.json)
// ---------------------------------------------------------------------------

pub const CHUNK: i32 = 8;
pub const SAFE_RADIUS: i32 = 3;
const SOLID_PCT: u32 = 6;
const PROP_PCT: u32 = 10;
/// Prop terrain is hashed under `seed ^ PROP_SEED_XOR` so obstacles and
/// solids never share a hash stream — same as the client.
const PROP_SEED_XOR: i32 = 0x5f3a7c11;

/// Exact port of `hashCell` in `ui/src/sandbox.js`: 32-bit integer math only
/// (`Math.imul` == `wrapping_mul`, `>>>` == unsigned shift). The JS side
/// coerces its arguments with `|0` before hashing; callers here pass `i32`
/// already. Parity is enforced by the committed fixture in `tests` below.
pub fn hash_cell(seed: i32, x: i32, y: i32) -> u32 {
    let mut h = (seed ^ x.wrapping_mul(0x27d4eb2fu32 as i32)) ^ y.wrapping_mul(0x9e3779b1u32 as i32);
    h = (h ^ ((h as u32) >> 15) as i32).wrapping_mul(0x85ebca6bu32 as i32);
    h = (h ^ ((h as u32) >> 13) as i32).wrapping_mul(0xc2b2ae35u32 as i32);
    (h as u32) ^ ((h as u32) >> 16)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cell {
    pub solid: bool,
    pub variant: u32,
}

/// Port of `cellAt`: the spawn safe zone is always open; otherwise solidity
/// is `hash % 100 < 6` and the variant rides the high bits.
pub fn cell_at(seed: i32, x: i32, y: i32) -> Cell {
    // i64 so the i32::MIN extreme cannot overflow abs() (the client's
    // Math.abs never overflows either).
    if (x as i64).abs().max((y as i64).abs()) <= SAFE_RADIUS as i64 {
        return Cell { solid: false, variant: 0 };
    }
    let h = hash_cell(seed, x, y);
    Cell {
        solid: (h % 100) < SOLID_PCT,
        variant: (h >> 8) & 3,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Prop {
    /// 0 none, 1 pylon (blocks), 2 floor stud (walkable), 3 slab (blocks).
    pub kind: u8,
    pub tint: u8,
    pub h: f64,
}

/// Port of `propAt` — including its quirk that tint/hue are computed (and
/// returned) even for empty cells, so the renderer's per-cell color jitter
/// matches between client and server.
pub fn prop_at(seed: i32, x: i32, y: i32) -> Prop {
    if cell_at(seed, x, y).solid {
        return Prop { kind: 0, tint: 0, h: 0.0 };
    }
    let h = hash_cell(seed ^ PROP_SEED_XOR, x, y);
    let r = h % 100;
    let tint = ((h >> 8) & 3) as u8;
    let hue = ((h >> 10) & 255) as f64 / 255.0;
    if r >= PROP_PCT {
        return Prop { kind: 0, tint, h: hue };
    }
    let kind = if r < 4 { 1 } else if r < 7 { 2 } else { 3 };
    Prop { kind, tint, h: hue }
}

/// Port of `cellBlocked`: solids and blocking props (pylon/slab) stop food
/// placement; floor studs stay walkable.
pub fn cell_blocked(seed: i32, x: i32, y: i32) -> bool {
    if cell_at(seed, x, y).solid {
        return true;
    }
    matches!(prop_at(seed, x, y).kind, 1 | 3)
}

/// Heading table — identical to `DIRS` in `ui/src/game.js` (index 0 = RIGHT,
/// +y is down, matching screen-space cell coords).
pub const DIRS: [(i32, i32); 4] = [(1, 0), (0, 1), (-1, 0), (0, -1)];
pub const DIR_NAMES: [&str; 4] = ["RIGHT", "DOWN", "LEFT", "UP"];

// ---------------------------------------------------------------------------
// Simulation constants — the headless world runs the client's TURBO cadence
// (52 ms/tick) with FEAST food, and catches up at most 60 s of wall time per
// request so a long-idle world cannot melt the pod on the first poll.
// ---------------------------------------------------------------------------

pub const TICK_MS: u64 = 52;
pub const MAX_CATCHUP_TICKS: u64 = 1152;
/// Downtime (wall clock) below which a checkpoint reload re-anchors silently.
/// Instance churn under steady traffic shows up as sub-threshold downtime on
/// every request; only real restarts (pod rolls, deploys) should log a
/// "recovered" chronicle event.
pub const RECOVER_LOG_MIN_MS: u64 = 5_000;
pub const FOOD_COUNT: usize = 6;
pub const WORMS_PER_WORLD: usize = 3;
pub const CHRONICLE_CAP: usize = 96;
pub const DISTRICT_CAP: usize = 256;
pub const MONUMENT_CAP: usize = 64;
/// Food further than this (Manhattan) from every worm head gets re-homed
/// nearer, mirroring `REHOME_MANHATTAN` in ui/src/game.js.
const REHOME_MANHATTAN: i32 = 22;
/// District maturity thresholds on `visits + meals * 8`; tier = count passed.
const TIER_THRESHOLDS: [u64; 5] = [12, 36, 80, 160, 320];
/// A district that reaches this tier raises a monument (one per district).
const MONUMENT_TIER: u8 = 3;

fn manhattan(a: (i32, i32), b: (i32, i32)) -> i32 {
    (a.0 - b.0).abs() + (a.1 - b.1).abs()
}

// ---------------------------------------------------------------------------
// Deterministic PRNG — xorshift64*, state persisted in the checkpoint so food
// placement stays deterministic across restarts. (The browser client seeds
// food from Math.random; parity with the client is only claimed for the
// terrain hash, which is what the fixture pins.)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: i32) -> Self {
        let mut s = hash_cell(seed, 0x6a09e667u32 as i32, 0xbb67ae85u32 as i32) as u64;
        if s == 0 {
            s = 0x9e37_79b9_7f4a_7c15;
        }
        Rng(s)
    }

    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    /// Uniform in [0, 1).
    pub fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

// ---------------------------------------------------------------------------
// Stuck guard — port of ui/src/stuck-guard.js (worm#45). The client keeps a
// per-episode training corpus; the headless world keeps the same detection +
// escape logic and reports episodes on the chronicle instead.
// ---------------------------------------------------------------------------

const GUARD_FRUIT_TICKS: u64 = 110;
const GUARD_DISP_WINDOW: u64 = 40;
const GUARD_DISP_THRESHOLD: u64 = 4;
const GUARD_ESCAPE_TICKS: u64 = 14;
const GUARD_ESCAPE_COOLDOWN: u64 = 10;
const GUARD_MAX_RUN: u64 = 6;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StuckGuard {
    ticks: u64,
    ticks_since_fruit: u64,
    /// Head positions (pre-move), `GUARD_DISP_WINDOW + 1` slots indexed by
    /// `ticks % (GUARD_DISP_WINDOW + 1)` — same ring as the client.
    ring: Vec<(i32, i32)>,
    escaping: bool,
    escape_dir: u8,
    escape_ticks_left: u64,
    cooldown: u64,
    ever_escaped: bool,
    episode_open: bool,
    episode_trigger: String,
    episode_start: u64,
}

/// One tick of detection: an optional heading override plus chronicle-worthy
/// episode transitions (open trigger / close resolution).
#[derive(Debug, Clone)]
pub struct GuardTick {
    pub dir: Option<u8>,
    pub opened: Option<String>,
    pub closed: Option<String>,
}

impl StuckGuard {
    pub fn new() -> Self {
        StuckGuard {
            ticks: 0,
            ticks_since_fruit: 0,
            ring: vec![(0, 0); (GUARD_DISP_WINDOW + 1) as usize],
            escaping: false,
            escape_dir: 0,
            escape_ticks_left: 0,
            cooldown: 0,
            ever_escaped: false,
            episode_open: false,
            episode_trigger: String::new(),
            episode_start: 0,
        }
    }

    /// Ticks since the worm last ate — the client's fruit-stuck signal.
    pub fn ticks_since_fruit(&self) -> u64 {
        self.ticks_since_fruit
    }

    pub fn is_escaping(&self) -> bool {
        self.escaping
    }

    /// One detection tick. `head` is the pre-move head (as in the client),
    /// `body` the worm's segments, `seed` the world seed; danger is terrain
    /// solidity plus the worm's own body (tail tip excluded — it vacates).
    pub fn tick(&mut self, head: (i32, i32), dir: u8, seed: i32, body: &[(i32, i32)]) -> GuardTick {
        self.ticks += 1;
        self.ticks_since_fruit += 1;
        let span = GUARD_DISP_WINDOW + 1;
        self.ring[(self.ticks % span) as usize] = head;
        let disp_valid = self.ticks > GUARD_DISP_WINDOW;
        let prev = if disp_valid {
            self.ring[((self.ticks - GUARD_DISP_WINDOW) % span) as usize]
        } else {
            head
        };
        let disp = if disp_valid {
            manhattan(head, prev) as u64
        } else {
            u64::MAX
        };
        let fruit_stuck = self.ticks_since_fruit >= GUARD_FRUIT_TICKS;
        let disp_stuck = disp_valid && disp < GUARD_DISP_THRESHOLD;

        if self.escaping {
            // Escape mode: hold the escape heading, re-pick only if it walls
            // in, end after GUARD_ESCAPE_TICKS (episode closes later, once
            // displacement reads healthy — exactly like the client).
            self.escape_ticks_left = self.escape_ticks_left.saturating_sub(1);
            let mut d = self.escape_dir;
            if blocked_ahead(head, d, seed, body, 1) {
                d = pick_escape_dir(head, self.escape_dir, seed, body);
                self.escape_dir = d;
            }
            if self.escape_ticks_left == 0 {
                self.escaping = false;
                self.cooldown = GUARD_ESCAPE_COOLDOWN;
                self.ever_escaped = true;
            }
            return GuardTick { dir: Some(d), opened: None, closed: None };
        }

        if self.cooldown > 0 {
            self.cooldown -= 1;
        }
        let stuck_now = fruit_stuck || disp_stuck;
        if stuck_now && self.cooldown == 0 {
            let trigger = if disp_stuck { "displacement" } else { "fruit" };
            let mut opened = None;
            if !self.episode_open {
                self.episode_open = true;
                self.episode_trigger = trigger.to_string();
                self.episode_start = self.ticks;
                opened = Some(trigger.to_string());
            }
            let d = pick_escape_dir(head, dir, seed, body);
            self.escaping = true;
            self.escape_dir = d;
            self.escape_ticks_left = GUARD_ESCAPE_TICKS;
            return GuardTick { dir: Some(d), opened, closed: None };
        }
        let mut closed = None;
        if self.episode_open && self.ever_escaped && !fruit_stuck && disp_valid && disp >= GUARD_DISP_THRESHOLD {
            closed = Some(self.close_episode("escaped"));
        }
        GuardTick { dir: None, opened: None, closed }
    }

    /// The worm ate: clears the fruit counter and closes any open episode.
    pub fn on_fruit(&mut self) -> Option<String> {
        self.ticks_since_fruit = 0;
        let closed = if self.episode_open { Some(self.close_episode("ate")) } else { None };
        self.escaping = false;
        self.escape_ticks_left = 0;
        self.cooldown = GUARD_ESCAPE_COOLDOWN;
        self.ever_escaped = false;
        closed
    }

    /// The worm died mid-episode.
    pub fn on_death(&mut self) -> Option<String> {
        if self.episode_open {
            Some(self.close_episode("died"))
        } else {
            None
        }
    }

    fn close_episode(&mut self, resolution: &str) -> String {
        let ticks = self.ticks.saturating_sub(self.episode_start);
        self.episode_open = false;
        self.escaping = false;
        self.escape_ticks_left = 0;
        self.cooldown = 0;
        self.ever_escaped = false;
        format!("{resolution} after {ticks} ticks")
    }
}

/// Danger at a cell: solid terrain or the worm's own body (tail tip excluded,
/// matching `hitsBody` in ui/src/game.js).
fn danger_at(seed: i32, body: &[(i32, i32)], x: i32, y: i32) -> bool {
    cell_at(seed, x, y).solid || hits_body(body, x, y)
}

fn hits_body(body: &[(i32, i32)], x: i32, y: i32) -> bool {
    let n = body.len().saturating_sub(1);
    body[..n].iter().any(|&(bx, by)| bx == x && by == y)
}

/// Bounded self-body flood-fill cap — mirrors FLOOD_CAP in ui/src/sim.js
/// (worm#58), aliased into the v2 sensor contract by worm#64.
const FLOOD_CAP: usize = 48;

/// Bounded self-body flood-fill (worm#58, sensor split worm#64): how much
/// NON-LETHAL space is reachable from the cell ahead of `head` in direction
/// `dir`? Sandbox lethality is the self-body only — terrain phases — so this
/// mirrors openArea() in ui/src/sim.js (lethal-free BFS, capped) for the v2
/// coil-clearance channel. A heading that coils into the worm's own body
/// reaches far less area.
fn open_area(body: &[(i32, i32)], head: (i32, i32), dir: u8) -> usize {
    let (dx, dy) = DIRS[dir as usize];
    let start = (head.0 + dx, head.1 + dy);
    if hits_body(body, start.0, start.1) {
        return 0;
    }
    let mut seen: std::collections::HashSet<(i32, i32)> =
        std::collections::HashSet::new();
    seen.insert(start);
    let mut queue: std::collections::VecDeque<(i32, i32)> =
        std::collections::VecDeque::new();
    queue.push_back(start);
    let mut reached = 0;
    while let Some(p) = queue.pop_front() {
        reached += 1;
        if reached >= FLOOD_CAP {
            break;
        }
        for &(ddx, ddy) in DIRS.iter() {
            let np = (p.0 + ddx, p.1 + ddy);
            if !seen.contains(&np) && !hits_body(body, np.0, np.1) {
                seen.insert(np);
                queue.push_back(np);
            }
        }
    }
    reached
}

fn blocked_ahead(head: (i32, i32), dir: u8, seed: i32, body: &[(i32, i32)], steps: u64) -> bool {
    let mut p = head;
    for _ in 0..steps {
        let (dx, dy) = DIRS[dir as usize];
        p = (p.0 + dx, p.1 + dy);
        if danger_at(seed, body, p.0, p.1) {
            return true;
        }
    }
    false
}

/// Consecutive open cells ahead, capped at GUARD_MAX_RUN (client: openSpace).
fn open_space(head: (i32, i32), dir: u8, seed: i32, body: &[(i32, i32)]) -> u64 {
    let mut score = 0u64;
    while score < GUARD_MAX_RUN && !blocked_ahead(head, dir, seed, body, score + 1) {
        score += 1;
    }
    score
}

/// Candidate order right, left, straight — first max wins (client:
/// pickEscapeDir), so ties resolve identically on both sides.
fn pick_escape_dir(head: (i32, i32), dir: u8, seed: i32, body: &[(i32, i32)]) -> u8 {
    let mut best = (dir + 1) % 4;
    let mut best_score = -1i64;
    for d in [(dir + 1) % 4, (dir + 3) % 4, dir] {
        let s = open_space(head, d, seed, body) as i64;
        if s > best_score {
            best_score = s;
            best = d;
        }
    }
    best
}

// ---------------------------------------------------------------------------
// World state
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Worm {
    pub id: u64,
    /// Head first.
    pub body: Vec<(i32, i32)>,
    /// Index into DIRS.
    pub dir: u8,
    pub meals: u64,
    pub ticks_alive: u64,
    pub guard: StuckGuard,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct District {
    pub cx: i32,
    pub cy: i32,
    /// Worm cell-entries into the district.
    pub visits: u64,
    pub meals: u64,
    pub last_visit: u64,
    pub tier: u8,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Monument {
    pub x: i32,
    pub y: i32,
    pub cx: i32,
    pub cy: i32,
    pub tier: u8,
    pub erected_tick: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChronicleEvent {
    pub tick: u64,
    pub kind: String,
    pub detail: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Totals {
    pub births: u64,
    pub deaths: u64,
    pub meals: u64,
    pub escapes: u64,
    pub monuments: u64,
    pub recoveries: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct World {
    pub v: u8,
    pub theme: String,
    pub seed: i32,
    pub tick: u64,
    pub worms: Vec<Worm>,
    /// (x, y) pairs — serializes as [[x,y],...].
    pub foods: Vec<(i32, i32)>,
    /// Keyed "{cx},{cy}"; bounded (DISTRICT_CAP), least-recently-visited evicted.
    pub districts: BTreeMap<String, District>,
    pub monuments: Vec<Monument>,
    /// Bounded ring (CHRONICLE_CAP) — the persistent world history.
    pub chronicle: Vec<ChronicleEvent>,
    pub rng: Rng,
    pub next_worm_id: u64,
    pub totals: Totals,
    /// Monotonic anchor for lazy ticks — runtime only, re-anchored on load
    /// (the monotonic epoch is not stable across processes).
    #[serde(skip)]
    last_tick_ms: u64,
    /// Wall-clock (epoch ms) anchor of the checkpoint — persisted. The
    /// monotonic clock restarts with every instance, so downtime between
    /// checkpoint saves is measured on the wall clock instead (see
    /// `World::recover`). Public because the route refreshes it at every
    /// checkpoint save.
    pub wall_ms: u64,
    /// Registry bookkeeping (eviction), runtime only.
    #[serde(skip)]
    pub last_seen_ms: u64,
}

impl World {
    pub fn new(theme: &str, seed: i32, now_ms: u64, wall_ms: u64) -> Self {
        let mut w = World {
            v: CHECKPOINT_VERSION,
            theme: theme.to_string(),
            seed,
            tick: 0,
            worms: Vec::new(),
            foods: Vec::new(),
            districts: BTreeMap::new(),
            monuments: Vec::new(),
            chronicle: Vec::new(),
            rng: Rng::new(seed),
            next_worm_id: 1,
            totals: Totals::default(),
            last_tick_ms: now_ms,
            wall_ms,
            last_seen_ms: now_ms,
        };
        w.push_event(
            "born",
            format!("world born (theme {theme}, seed {seed}, {WORMS_PER_WORLD} worms)"),
        );
        for k in 0..WORMS_PER_WORLD {
            let head = ((k as i32) * 10 - 10, 0);
            let worm = w.spawn_worm(head);
            w.worms.push(worm);
        }
        w.sync_food();
        w
    }

    /// Deserialize a persisted checkpoint; rejects foreign schema versions so
    /// the caller can degrade to a fresh world instead of panicking.
    pub fn from_checkpoint(text: &str) -> anyhow::Result<World> {
        let w: World = serde_json::from_str(text)?;
        if w.v != CHECKPOINT_VERSION {
            anyhow::bail!("unsupported checkpoint version {}", w.v);
        }
        Ok(w)
    }

    pub fn to_checkpoint(&self) -> anyhow::Result<String> {
        Ok(serde_json::to_string(self)?)
    }

    /// Re-anchor after a checkpoint load and catch the world up on the
    /// downtime since that checkpoint. Returns the number of ticks
    /// simulated.
    ///
    /// Downtime is measured on the **wall clock** (stable across processes
    /// and instances); `now_ms` is the current monotonic reading, only valid
    /// as the new intra-instance anchor. Catch-up is clamped to
    /// `MAX_CATCHUP_TICKS` — time beyond the clamp is skipped (the world
    /// blinks through long downtime instead of grinding to catch up, so an
    /// old world cannot melt the pod on the first poll after a long idle).
    /// A wall clock *behind* the anchor (NTP step, clock skew) simply means
    /// zero downtime. Downtime below `RECOVER_LOG_MIN_MS` re-anchors
    /// silently — that is instance churn under steady traffic, not a
    /// restart; only real restarts log a chronicle event.
    pub fn recover(&mut self, now_ms: u64, wall_now_ms: u64) -> u64 {
        let tick = self.tick;
        let downtime_ms = wall_now_ms.saturating_sub(self.wall_ms);
        let mut delta = downtime_ms / TICK_MS;
        if delta > MAX_CATCHUP_TICKS {
            delta = MAX_CATCHUP_TICKS;
        }
        for _ in 0..delta {
            self.step();
        }
        self.last_tick_ms = now_ms;
        self.wall_ms = wall_now_ms;
        self.totals.recoveries += 1;
        if downtime_ms >= RECOVER_LOG_MIN_MS {
            self.push_event(
                "recovered",
                format!("resumed from checkpoint at tick {tick} after {downtime_ms}ms downtime"),
            );
        }
        delta
    }

    /// Lazy advance: whole ticks implied by elapsed monotonic time, clamped
    /// to MAX_CATCHUP_TICKS. Returns the number of ticks simulated.
    ///
    /// A `now_ms` *behind* the anchor means the monotonic clock restarted
    /// (process/host rebase): re-anchor and simulate nothing rather than
    /// chasing negative time.
    pub fn advance_to(&mut self, now_ms: u64) -> u64 {
        if now_ms < self.last_tick_ms {
            self.last_tick_ms = now_ms;
            return 0;
        }
        let mut delta = (now_ms - self.last_tick_ms) / TICK_MS;
        if delta > MAX_CATCHUP_TICKS {
            delta = MAX_CATCHUP_TICKS;
            self.last_tick_ms = now_ms;
        } else {
            self.last_tick_ms += delta * TICK_MS;
        }
        for _ in 0..delta {
            self.step();
        }
        delta
    }

    /// Whether any chronicle event is newer than `since` (stream gate).
    pub fn has_events_since(&self, since: u64) -> bool {
        self.chronicle.iter().any(|e| e.tick > since)
    }

    fn spawn_worm(&mut self, head: (i32, i32)) -> Worm {
        let id = self.next_worm_id;
        self.next_worm_id += 1;
        self.totals.births += 1;
        self.push_event("birth", format!("worm #{id} hatched at ({},{})", head.0, head.1));
        Worm {
            id,
            body: vec![head, (head.0 - 1, head.1), (head.0 - 2, head.1), (head.0 - 3, head.1)],
            dir: 0,
            meals: 0,
            ticks_alive: 0,
            guard: StuckGuard::new(),
        }
    }

    fn push_event(&mut self, kind: &str, detail: String) {
        self.chronicle.push(ChronicleEvent {
            tick: self.tick,
            kind: kind.to_string(),
            detail,
        });
        if self.chronicle.len() > CHRONICLE_CAP {
            let excess = self.chronicle.len() - CHRONICLE_CAP;
            self.chronicle.drain(0..excess);
        }
    }

    /// One simulation tick — the headless mirror of `stepGame` in
    /// ui/src/game.js (sans LLM chaos and rendering): re-home food, then per
    /// worm: sensors → brains → turn → stuck guard → move (phase-through) →
    /// eat/grow → district tally.
    pub fn step(&mut self) {
        self.tick += 1;
        self.rehome_food();
        for i in 0..self.worms.len() {
            self.step_worm(i);
        }
    }

    fn step_worm(&mut self, i: usize) {
        // 1. The exact v2 12-sensor contract from computeSensors() in game.js
        //    (worm#64: lethal/phaseable split, fruit frame, drought, coil).
        let sensors = self.compute_sensors(i);
        // 2. The same autopilot MLP the browser pilot runs (12 → 16 → 3).
        let (action, _probs) = brains::step(&sensors);
        // 3. Turn.
        {
            let w = &mut self.worms[i];
            w.dir = match action {
                1 => (w.dir + 3) % 4,
                2 => (w.dir + 1) % 4,
                _ => w.dir,
            };
        }
        // 4. Stuck guard (pre-move head, as in the client).
        let id = self.worms[i].id;
        let guard_outcome = {
            let w = &mut self.worms[i];
            let head = w.body[0];
            let dir = w.dir;
            w.guard.tick(head, dir, self.seed, &w.body)
        };
        if let Some(trigger) = &guard_outcome.opened {
            self.totals.escapes += 1;
            let dir_name = guard_outcome
                .dir
                .map(|d| DIR_NAMES[d as usize])
                .unwrap_or("?");
            self.push_event("stuck", format!("worm #{id} wedged ({trigger}) — escaping via {dir_name}"));
        }
        if let Some(resolution) = &guard_outcome.closed {
            self.push_event("unstick", format!("worm #{id} {resolution}"));
        }
        if let Some(d) = guard_outcome.dir {
            self.worms[i].dir = d;
        }
        // 5. Move — phase-through terrain; only self-collision kills.
        let next = {
            let w = &self.worms[i];
            let (dx, dy) = DIRS[w.dir as usize];
            (w.body[0].0 + dx, w.body[0].1 + dy)
        };
        if hits_body(&self.worms[i].body, next.0, next.1) {
            let (id, meals, ticks, head) = {
                let w = &self.worms[i];
                (w.id, w.meals, w.ticks_alive, w.body[0])
            };
            if let Some(r) = self.worms[i].guard.on_death() {
                self.push_event("unstick", format!("worm #{id} {r}"));
            }
            self.push_event(
                "death",
                format!("worm #{id} died at ({},{}) — {meals} meals, {ticks} ticks", head.0, head.1),
            );
            self.totals.deaths += 1;
            let fresh = self.spawn_worm((0, 0));
            self.worms[i] = fresh;
            return;
        }
        self.worms[i].body.insert(0, next);
        // 6. Eat or grow-shrink.
        let ate = match self.foods.iter().position(|f| f.0 == next.0 && f.1 == next.1) {
            Some(idx) => {
                self.foods.remove(idx);
                true
            }
            None => false,
        };
        self.worms[i].ticks_alive += 1;
        if ate {
            self.worms[i].meals += 1;
            self.totals.meals += 1;
            if let Some(r) = self.worms[i].guard.on_fruit() {
                self.push_event("unstick", format!("worm #{} {r}", self.worms[i].id));
            }
            self.push_event("meal", format!("worm #{} ate at ({},{})", self.worms[i].id, next.0, next.1));
            self.sync_food();
        } else {
            self.worms[i].body.pop();
        }
        // 7. District maturity (successful moves only).
        self.tally_district(next, ate);
    }

    /// The v2 12-sensor contract (worm#64) — mirrors computeSensors() in
    /// ui/src/game.js: lethal danger S/L/R (self-body only in the sandbox —
    /// terrain phases), phaseable terrain S/L/R, the nearest-food heading
    /// frame, drought pressure and body-coil clearance. The old v1 vector
    /// (3× v1 danger + fruit frame + a constant turbo flag) fed an 8-input
    /// brain that no longer exists: brains::step is 12→16→3 and /api/step
    /// rejects anything else.
    fn compute_sensors(&self, i: usize) -> [f32; 12] {
        let w = &self.worms[i];
        let head = w.body[0];
        let d_s = w.dir as usize;
        let d_l = ((w.dir + 3) % 4) as usize;
        let d_r = ((w.dir + 1) % 4) as usize;
        // v2 domain split: sandbox lethality is the self-body ONLY (movement
        // phases through terrain), so `danger` reads hits_body — never the v1
        // solid-terrain conflation.
        let danger = |p: (i32, i32)| hits_body(&w.body, p.0, p.1);
        // Phaseable matter: solid district blocks + cell-occupying props
        // (cell_blocked) — the worm moves through them, the sensors report.
        let phase = |p: (i32, i32)| cell_blocked(self.seed, p.0, p.1);
        let step = |d: usize| (head.0 + DIRS[d].0, head.1 + DIRS[d].1);
        // Nearest food by Manhattan (first minimum wins, like the client's
        // strict `<` scan); the client defaults to (10,8) with no food.
        let target = self
            .foods
            .iter()
            .min_by_key(|f| manhattan((f.0, f.1), head))
            .map(|f| (f.0, f.1))
            .unwrap_or((10, 8));
        let dx = target.0 - head.0;
        let dy = target.1 - head.1;
        let fwd = dx * DIRS[d_s].0 + dy * DIRS[d_s].1;
        let right = dx * DIRS[d_r].0 + dy * DIRS[d_r].1;
        // Drought pressure on the guard's clock (client: stuck.state() with
        // fruitTicks = GUARD_FRUIT_TICKS = 110 on both sides).
        let drought =
            (w.guard.ticks_since_fruit() as f32 / GUARD_FRUIT_TICKS as f32).min(1.0);
        // Body-coil clearance: bounded self-body flood-fill ahead / cap.
        let coil = open_area(&w.body, head, w.dir) as f32 / FLOOD_CAP as f32;
        [
            danger(step(d_s)) as u8 as f32,
            danger(step(d_l)) as u8 as f32,
            danger(step(d_r)) as u8 as f32,
            phase(step(d_s)) as u8 as f32,
            phase(step(d_l)) as u8 as f32,
            phase(step(d_r)) as u8 as f32,
            (fwd > 0) as u8 as f32,
            (right < 0) as u8 as f32,
            (right > 0) as u8 as f32,
            ((fwd < 0) && (right == 0)) as u8 as f32,
            drought,
            coil,
        ]
    }

    /// Keep food reachable: anything farther than REHOME_MANHATTAN from every
    /// head is re-homed near the nearest head (client: sandboxFoodSpot).
    fn rehome_food(&mut self) {
        for fi in 0..self.foods.len() {
            let nearest = self.nearest_head(self.foods[fi]);
            if nearest.1 > REHOME_MANHATTAN {
                if let Some(spot) = self.food_spot(nearest.0) {
                    self.foods[fi] = spot;
                }
            }
        }
    }

    fn nearest_head(&self, food: (i32, i32)) -> ((i32, i32), i32) {
        let mut best = ((0, 0), i32::MAX);
        for w in &self.worms {
            let d = manhattan(food, w.body[0]);
            if d < best.1 {
                best = (w.body[0], d);
            }
        }
        best
    }

    /// Deterministic stand-in for sandboxFoodSpot: ring 3..12 around a head,
    /// blocked/occupied cells rejected, bounded attempts.
    fn food_spot(&mut self, head: (i32, i32)) -> Option<(i32, i32)> {
        for _ in 0..60 {
            let ang = self.rng.next_f64() * 2.0 * std::f64::consts::PI;
            let r = 3.0 + self.rng.next_f64() * 9.0;
            let x = head.0 + (ang.cos() * r).round() as i32;
            let y = head.1 + (ang.sin() * r).round() as i32;
            if cell_blocked(self.seed, x, y) || self.occupied(x, y) {
                continue;
            }
            return Some((x, y));
        }
        None
    }

    fn occupied(&self, x: i32, y: i32) -> bool {
        self.worms
            .iter()
            .any(|w| w.body.iter().any(|&(bx, by)| bx == x && by == y))
            || self.foods.iter().any(|&(fx, fy)| fx == x && fy == y)
    }

    /// Maintain FOOD_COUNT apples around the primary head (client:
    /// syncFoodCount; headless worlds keep the FEAST count fixed).
    fn sync_food(&mut self) {
        let head = self.worms[0].body[0];
        for _ in 0..200 {
            if self.foods.len() >= FOOD_COUNT {
                break;
            }
            match self.food_spot(head) {
                Some(spot) => self.foods.push(spot),
                None => break,
            }
        }
    }

    /// Visit/meal tally + tier progression + monument raising for the
    /// district containing `cell`.
    fn tally_district(&mut self, cell: (i32, i32), ate: bool) {
        let cx = cell.0.div_euclid(CHUNK);
        let cy = cell.1.div_euclid(CHUNK);
        let key = format!("{cx},{cy}");
        {
            let d = self
                .districts
                .entry(key)
                .or_insert(District { cx, cy, visits: 0, meals: 0, last_visit: 0, tier: 0 });
            d.visits += 1;
            if ate {
                d.meals += 1;
            }
            d.last_visit = self.tick;
            let activity = d.visits + d.meals * 8;
            let tier = TIER_THRESHOLDS.iter().filter(|t| activity >= **t).count() as u8;
            if tier > d.tier {
                d.tier = tier;
                let detail =
                    format!("district ({cx},{cy}) matured to tier {tier} (activity {activity})");
                self.push_event("district", detail);
                if tier >= MONUMENT_TIER
                    && !self.monuments.iter().any(|m| m.cx == cx && m.cy == cy)
                {
                    self.raise_monument(cx, cy, tier);
                }
            }
        }
        // Bound the map: evict the least recently visited district.
        if self.districts.len() > DISTRICT_CAP {
            if let Some((k, _)) = self.districts.iter().min_by_key(|(_, d)| d.last_visit) {
                let k = k.clone();
                self.districts.remove(&k);
            }
        }
    }

    /// Raise a monument in a district: the first unblocked cell ordered by
    /// distance from the district centre (then x, then y) — deterministic,
    /// no PRNG involved.
    fn raise_monument(&mut self, cx: i32, cy: i32, tier: u8) {
        let centre = (cx * CHUNK + 4, cy * CHUNK + 4);
        let mut candidates: Vec<(i64, i32, i32)> = Vec::new();
        for dx in 0..CHUNK {
            for dy in 0..CHUNK {
                let x = cx * CHUNK + dx;
                let y = cy * CHUNK + dy;
                let dist = ((x - centre.0).abs() + (y - centre.1).abs()) as i64;
                candidates.push((dist, x, y));
            }
        }
        candidates.sort();
        for (_, x, y) in candidates {
            if !cell_blocked(self.seed, x, y) {
                if self.monuments.len() >= MONUMENT_CAP {
                    self.monuments.remove(0);
                }
                self.monuments.push(Monument {
                    x,
                    y,
                    cx,
                    cy,
                    tier,
                    erected_tick: self.tick,
                });
                self.totals.monuments += 1;
                self.push_event(
                    "monument",
                    format!("monument raised at ({x},{y}) in district ({cx},{cy}) tier {tier}"),
                );
                return;
            }
        }
        // Fully blocked district (astronomically rare): no monument this time.
    }

    /// Live snapshot for `GET /api/world/:theme`.
    pub fn snapshot(&self, advanced: u64, persistence: &str) -> serde_json::Value {
        let mut top_districts: Vec<&District> = self.districts.values().collect();
        top_districts.sort_by(|a, b| {
            b.tier.cmp(&a.tier).then(b.visits.cmp(&a.visits)).then(a.cx.cmp(&b.cx)).then(a.cy.cmp(&b.cy))
        });
        top_districts.truncate(5);
        json!({
            "theme": self.theme,
            "seed": self.seed,
            "tick": self.tick,
            "advanced": advanced,
            "pace_ms_per_tick": TICK_MS,
            "max_catchup_ticks": MAX_CATCHUP_TICKS,
            "persistence": { "kv": persistence },
            "worms": self.worms.iter().map(|w| json!({
                "id": w.id,
                "head": [w.body[0].0, w.body[0].1],
                "dir": DIR_NAMES[w.dir as usize],
                "length": w.body.len(),
                "meals": w.meals,
                "ticks_alive": w.ticks_alive,
                "ticks_since_fruit": w.guard.ticks_since_fruit(),
                "escaping": w.guard.is_escaping(),
            })).collect::<Vec<_>>(),
            "food": self.foods.iter().map(|f| json!([f.0, f.1])).collect::<Vec<_>>(),
            "monuments": self.monuments.iter().map(|m| json!({
                "x": m.x, "y": m.y, "district": [m.cx, m.cy],
                "tier": m.tier, "erected_tick": m.erected_tick,
            })).collect::<Vec<_>>(),
            "districts": {
                "tracked": self.districts.len(),
                "top": top_districts.iter().map(|d| json!({
                    "district": [d.cx, d.cy], "tier": d.tier,
                    "visits": d.visits, "meals": d.meals, "last_visit": d.last_visit,
                })).collect::<Vec<_>>(),
            },
            "totals": json!({
                "births": self.totals.births, "deaths": self.totals.deaths,
                "meals": self.totals.meals, "escapes": self.totals.escapes,
                "monuments": self.totals.monuments, "recoveries": self.totals.recoveries,
            }),
            "chronicle": self.chronicle.iter().rev().take(12).rev().collect::<Vec<_>>(),
        })
    }

    /// Spectator feed for `GET /api/world/:theme/stream`: chronicle events
    /// newer than `since` plus a compact live state.
    pub fn stream_view(&self, since: u64, advanced: u64, waited_ms: u64, persistence: &str) -> serde_json::Value {
        json!({
            "theme": self.theme,
            "seed": self.seed,
            "tick": self.tick,
            "advanced": advanced,
            "since": since,
            "waited_ms": waited_ms,
            "persistence": { "kv": persistence },
            "events": self.chronicle.iter().filter(|e| e.tick > since).collect::<Vec<_>>(),
            "worms": self.worms.iter().map(|w| json!({
                "id": w.id,
                "head": [w.body[0].0, w.body[0].1],
                "length": w.body.len(),
                "meals": w.meals,
                "ticks_since_fruit": w.guard.ticks_since_fruit(),
                "escaping": w.guard.is_escaping(),
            })).collect::<Vec<_>>(),
            "monument_count": self.monuments.len(),
            "districts_tracked": self.districts.len(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The committed parity fixture — generated from ui/src/sandbox.js by
    /// ui/test/gen-hash-parity.mjs, re-verified on the JS side by
    /// ui/test/hash-parity.test.mjs in CI.
    const FIXTURE: &str = include_str!("../ui/test/hash-parity.json");

    #[derive(Deserialize)]
    struct Fixture {
        vectors: Vec<FxVector>,
    }

    #[derive(Deserialize)]
    struct FxVector {
        seed: i32,
        x: i32,
        y: i32,
        hash: u32,
        solid: bool,
        variant: u32,
        kind: u8,
        tint: u8,
        /// Prop hue as an integer byte (round(h * 255)) — the fixture pins
        /// integers only; serde_json's default float parser is not correctly
        /// rounded for every input.
        hue: u32,
        blocked: bool,
    }

    #[test]
    fn terrain_matches_js_fixture() {
        let fx: Fixture = serde_json::from_str(FIXTURE).expect("fixture parses");
        assert!(fx.vectors.len() > 200, "fixture too small: {}", fx.vectors.len());
        for v in &fx.vectors {
            let label = format!("seed {} cell {},{}", v.seed, v.x, v.y);
            assert_eq!(hash_cell(v.seed, v.x, v.y), v.hash, "{label} hash");
            let cell = cell_at(v.seed, v.x, v.y);
            assert_eq!(cell.solid, v.solid, "{label} solid");
            assert_eq!(cell.variant, v.variant, "{label} variant");
            let prop = prop_at(v.seed, v.x, v.y);
            assert_eq!(prop.kind, v.kind, "{label} prop kind");
            assert_eq!(prop.tint, v.tint, "{label} prop tint");
            // prop.h is the hue byte / 255 (IEEE division, identical on both
            // sides); compare the pinned integer byte, not the float.
            assert_eq!((prop.h * 255.0).round() as u32, v.hue, "{label} prop hue");
            assert_eq!(cell_blocked(v.seed, v.x, v.y), v.blocked, "{label} blocked");
        }
    }

    #[test]
    fn safe_zone_is_always_open() {
        for seed in [1, 1337, 99999, -42] {
            for x in -SAFE_RADIUS..=SAFE_RADIUS {
                for y in -SAFE_RADIUS..=SAFE_RADIUS {
                    assert!(!cell_at(seed, x, y).solid, "seed {seed} cell {x},{y} solid");
                }
            }
        }
    }

    #[test]
    fn terrain_densities_match_the_client() {
        // Mirrors the bounds in ui/test/sandbox-world.test.mjs: ~6% solids,
        // ~10% of open cells props.
        let mut solid = 0u32;
        let mut open = 0u32;
        let mut props = 0u32;
        let mut total = 0u32;
        for seed in [1, 1337, 99999, -42] {
            for x in -96..96 {
                for y in -96..96 {
                    total += 1;
                    if cell_at(seed, x, y).solid {
                        solid += 1;
                    } else {
                        open += 1;
                        if prop_at(seed, x, y).kind != 0 {
                            props += 1;
                        }
                    }
                }
            }
        }
        let solid_pct = 100.0 * solid as f64 / total as f64;
        let prop_pct = 100.0 * props as f64 / open as f64;
        assert!(
            (4.5..7.5).contains(&solid_pct),
            "solid density {solid_pct:.2}% outside 4.5-7.5%"
        );
        assert!(
            (8.0..12.0).contains(&prop_pct),
            "prop density {prop_pct:.2}% outside 8-12%"
        );
    }

    #[test]
    fn lazy_ticks_advance_clamp_and_reanchor() {
        let mut w = World::new("CYBER", 7, 0, 0);
        // Exact cadence: 10 ticks per 520 ms.
        assert_eq!(w.advance_to(520), 10);
        assert_eq!(w.tick, 10);
        // Sub-tick remainder does not advance.
        assert_eq!(w.advance_to(571), 0);
        // One more whole tick.
        assert_eq!(w.advance_to(623), 1);
        assert_eq!(w.tick, 11);
        // Huge idle gap clamps to the catch-up cap and re-anchors.
        let far = w.last_tick_ms + MAX_CATCHUP_TICKS * TICK_MS * 5;
        assert_eq!(w.advance_to(far), MAX_CATCHUP_TICKS);
        // Monotonic clock went backwards (restart/rebase): re-anchor, no ticks.
        let anchored = w.last_tick_ms;
        assert_eq!(w.advance_to(anchored.saturating_sub(1000)), 0);
        assert_eq!(w.last_tick_ms, anchored - 1000);
    }

    #[test]
    fn same_seed_same_world_byte_identical() {
        let mut a = World::new("MATRIX", 1337, 0, 0);
        let mut b = World::new("MATRIX", 1337, 0, 0);
        for t in 1..=500u64 {
            let now = t * TICK_MS;
            a.advance_to(now);
            b.advance_to(now);
        }
        assert_eq!(a.tick, 500);
        assert_eq!(a.to_checkpoint().unwrap(), b.to_checkpoint().unwrap());
    }

    #[test]
    fn different_seeds_diverge() {
        let mut a = World::new("CYBER", 1, 0, 0);
        let mut b = World::new("CYBER", 2, 0, 0);
        for t in 1..=200u64 {
            a.advance_to(t * TICK_MS);
            b.advance_to(t * TICK_MS);
        }
        assert_ne!(a.to_checkpoint().unwrap(), b.to_checkpoint().unwrap());
    }

    /// The acceptance criterion "survives a pod restart" at the logic level:
    /// a world checkpointed mid-run, reloaded in a "new process" (fresh
    /// monotonic epoch, wall clock moved on), catches up on the downtime and
    /// continues exactly where the uninterrupted world would be.
    #[test]
    fn checkpoint_roundtrip_survives_restart() {
        let mut a = World::new("GARDEN", 42, 0, 1_000);
        a.advance_to(300 * TICK_MS);
        // The route refreshes the wall anchor at every checkpoint save.
        a.wall_ms = 1_000 + 300 * TICK_MS;
        let cp = a.to_checkpoint().unwrap();

        // "New process" 10 s later: fresh monotonic epoch, wall clock moved on.
        let wall2 = a.wall_ms + 10_000;
        let mut a2 = World::from_checkpoint(&cp).unwrap();
        a2.last_seen_ms = 0;
        let caught_up = a2.recover(50_000, wall2);
        assert_eq!(caught_up, 10_000 / TICK_MS);
        a2.advance_to(50_000 + 100 * TICK_MS);

        // Uninterrupted reference: same total number of ticks.
        let mut b = World::new("GARDEN", 42, 0, 1_000);
        b.advance_to((300 + 10_000 / TICK_MS + 100) * TICK_MS);

        assert_eq!(a2.tick, b.tick);
        // Compare everything except the chronicle (the recovered world has one
        // extra "recovered" event), the recovery counter, and the wall anchor
        // (a runtime value: the recovered world's is refreshed on reload).
        let mut va = serde_json::to_value(&a2).unwrap();
        let mut vb = serde_json::to_value(&b).unwrap();
        va.as_object_mut().unwrap().remove("chronicle");
        vb.as_object_mut().unwrap().remove("chronicle");
        va.as_object_mut().unwrap().remove("wall_ms");
        vb.as_object_mut().unwrap().remove("wall_ms");
        va["totals"]["recoveries"] = serde_json::json!(0);
        vb["totals"]["recoveries"] = serde_json::json!(0);
        assert_eq!(va, vb, "restarted world diverged from uninterrupted world");
        // The recovery is visible in history.
        assert!(a2.chronicle.iter().any(|e| e.kind == "recovered"));
    }

    /// Catch-up semantics of `recover`: sub-threshold downtime (instance
    /// churn under steady traffic) is silent, multi-hour downtime is clamped
    /// to MAX_CATCHUP_TICKS, and a wall clock behind the anchor (skew) is a
    /// no-op instead of a panic.
    #[test]
    fn recover_catchup_clamps_and_churn_is_silent() {
        let base = World::new("CYBER", 7, 0, 1_000);
        let cp = base.to_checkpoint().unwrap();

        // 1 s downtime: catch up, but no chronicle event (churn, not restart).
        let mut churn = World::from_checkpoint(&cp).unwrap();
        let caught = churn.recover(0, 1_000 + 1_000);
        assert_eq!(caught, 1_000 / TICK_MS);
        assert!(!churn.chronicle.iter().any(|e| e.kind == "recovered"));

        // 10 h downtime: clamped, logged once.
        let mut rolled = World::from_checkpoint(&cp).unwrap();
        let caught = rolled.recover(0, 1_000 + 10 * 3_600_000);
        assert_eq!(caught, MAX_CATCHUP_TICKS);
        assert!(rolled.chronicle.iter().any(|e| e.kind == "recovered"));

        // Wall clock behind the anchor: zero downtime, no panic.
        let mut skewed = World::from_checkpoint(&cp).unwrap();
        assert_eq!(skewed.recover(0, 500), 0);
        assert_eq!(skewed.tick, 0);
    }

    #[test]
    fn foreign_checkpoint_version_is_rejected() {
        let mut w = World::new("CYBER", 1, 0, 0);
        w.v = 99;
        let cp = w.to_checkpoint().unwrap();
        assert!(World::from_checkpoint(&cp).is_err());
        assert!(World::from_checkpoint("not json").is_err());
    }

    #[test]
    fn simulation_runs_eats_and_matures_districts() {
        let mut w = World::new("CYBER", 1337, 0, 0);
        assert_eq!(w.worms.len(), WORMS_PER_WORLD);
        assert_eq!(w.foods.len(), FOOD_COUNT);
        assert_eq!(w.tick, 0);
        for t in 1..=4000u64 {
            w.advance_to(t * TICK_MS);
        }
        assert_eq!(w.tick, 4000);
        // The food economy works: worms ate.
        assert!(w.totals.meals > 0, "no meals in 4000 ticks");
        assert!(w.chronicle.iter().any(|e| e.kind == "meal"));
        // Districts matured and monuments were raised.
        assert!(!w.districts.is_empty());
        let max_tier = w.districts.values().map(|d| d.tier).max().unwrap_or(0);
        assert!(max_tier >= MONUMENT_TIER, "max district tier {max_tier} < {MONUMENT_TIER}");
        assert!(!w.monuments.is_empty(), "no monuments after 4000 ticks");
        // Bounds hold.
        assert!(w.chronicle.len() <= CHRONICLE_CAP);
        assert!(w.districts.len() <= DISTRICT_CAP);
        assert!(w.monuments.len() <= MONUMENT_CAP);
        assert_eq!(w.foods.len(), FOOD_COUNT);
    }

    #[test]
    fn self_collision_kills_and_respawns() {
        let mut w = World::new("CYBER", 5, 0, 0);
        // Force a wedge-free spiral: head at (0,0) with body coils around the
        // destination (1,0) — moving RIGHT must kill.
        w.worms[0].body = vec![
            (0, 0), (1, 0), (1, -1), (0, -1), (-1, -1), (-1, 0), (-1, 1), (0, 1), (1, 1),
        ];
        w.worms[0].dir = 0; // RIGHT
        let deaths_before = w.totals.deaths;
        let id_before = w.worms[0].id;
        w.step();
        assert_eq!(w.totals.deaths, deaths_before + 1);
        assert_ne!(w.worms[0].id, id_before, "worm did not respawn with a new id");
        assert_eq!(w.worms[0].body[0], (0, 0), "respawn head not at origin");
        assert!(w.chronicle.iter().any(|e| e.kind == "death"));
    }

    #[test]
    fn guard_fires_on_displacement_and_fruit() {
        // Displacement: a head that never moves reads disp 0 once the window
        // fills — the client wedges after GUARD_DISP_WINDOW+1 ticks.
        let mut g = StuckGuard::new();
        let mut opened = None;
        for t in 1..=GUARD_DISP_WINDOW + 1 {
            let out = g.tick((5, 5), 0, 1, &[]);
            if out.opened.is_some() {
                opened = out.opened;
                assert_eq!(t, GUARD_DISP_WINDOW + 1);
                assert!(out.dir.is_some(), "escape heading not returned");
                break;
            }
        }
        assert_eq!(opened.as_deref(), Some("displacement"));
        assert!(g.is_escaping());

        // Fruit: healthy displacement but no meal for GUARD_FRUIT_TICKS.
        let mut g2 = StuckGuard::new();
        let mut opened2 = None;
        for t in 1..=GUARD_FRUIT_TICKS {
            let head = (t as i32, 0); // straight-line walk: disp stays 40
            let out = g2.tick(head, 0, 1, &[]);
            if out.opened.is_some() {
                opened2 = out.opened;
                assert_eq!(t, GUARD_FRUIT_TICKS);
                break;
            }
        }
        assert_eq!(opened2.as_deref(), Some("fruit"));

        // The episode runs a few ticks (escape hold), then eating closes it.
        for _ in 0..5 {
            let out = g2.tick((GUARD_FRUIT_TICKS as i32 + 1, 0), 0, 1, &[]);
            assert!(out.dir.is_some(), "escape heading missing mid-episode");
        }
        let closed = g2.on_fruit();
        assert_eq!(closed.as_deref(), Some("ate after 5 ticks"));
        assert!(!g2.is_escaping());
        assert_eq!(g2.ticks_since_fruit(), 0);
    }

    #[test]
    fn guard_escape_holds_then_releases() {
        let mut g = StuckGuard::new();
        // Trigger displacement escape at tick 41.
        let mut escape_dir = None;
        for _ in 1..=GUARD_DISP_WINDOW + 1 {
            let out = g.tick((5, 5), 0, 1, &[]);
            if out.dir.is_some() {
                escape_dir = out.dir;
                break;
            }
        }
        let d = escape_dir.unwrap();
        assert!(matches!(d, 1 | 2 | 3), "escape heading {d}");
        // Escape holds for GUARD_ESCAPE_TICKS, then releases into cooldown.
        for _ in 0..GUARD_ESCAPE_TICKS - 1 {
            let out = g.tick((5, 5), d, 1, &[]);
            assert_eq!(out.dir, Some(d), "escape heading changed mid-escape");
        }
        assert!(g.is_escaping());
        let out = g.tick((5, 5), d, 1, &[]);
        assert_eq!(out.dir, Some(d));
        assert!(!g.is_escaping(), "escape did not release after {GUARD_ESCAPE_TICKS} ticks");
    }

    #[test]
    fn rng_is_deterministic_and_bounded() {
        let mut a = Rng::new(9);
        let mut b = Rng::new(9);
        for _ in 0..1000 {
            assert_eq!(a.next_u64(), b.next_u64());
            let fa = a.next_f64();
            let fb = b.next_f64();
            assert_eq!(fa, fb);
            assert!((0.0..1.0).contains(&fa), "next_f64 out of range: {fa}");
        }
    }
}