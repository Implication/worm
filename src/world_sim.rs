//! Headless in-cluster world simulation (worm#65).
//!
//! One lightweight autonomous world per theme/seed, advanced **lazily on HTTP
//! traffic** (`delta_ticks = clamp((now - last_tick) / TICK_MS, 0, cap)`) so
//! idle pods burn zero CPU yet a world that nobody watched for an hour wakes
//! up exactly where a 24/7 loop would have left it. The whole state — worms,
//! food, district maturity, monuments, a bounded chronicle and the Living
//! World bridge (worm#111: mutation ledger, director clock, resident cast,
//! Living World feed) — serializes to one JSON checkpoint per world, persisted
//! to the Spin default key-value store so history survives Argo pod rolls.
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

use crate::{brains, landmark, world_journal};

/// Checkpoint schema version. Bump on any incompatible state-shape change;
/// `World::from_checkpoint` rejects others so a stale blob degrades to a
/// fresh world instead of a parse panic.
///
/// v2 (worm#111): added the Living World bridge block (`living` — mutation
/// ledger, director clock, resident cast, feed, derived slot marks). v1 blobs
/// are rejected and the route recreates a fresh world (graceful reset).
pub const CHECKPOINT_VERSION: u8 = 2;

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
// Living World bridge (worm#111)
// ---------------------------------------------------------------------------
//
// Server-side counterpart of the client's Living World systems: the slot-based
// World Mutation Ledger (ui/src/world-ledger.js), the autonomous World Director
// clock (ui/src/world-director.js) and the Named NPC Residents
// (ui/src/residents.js). The client owns the RENDERING of these systems
// (voxel structures, weather coats, resident sprites); the server owns the
// HEADLESS WORLD STATE so a world keeps evolving between browser visits and
// survives Spin pod restarts:
//
//   * every director proposal / coat / storm-damage / death mutation appends a
//     ledger entry (bounded at LEDGER_CAP — the same cap the client store
//     enforces, so hydration never exceeds what the client can hold),
//   * director rows + resident milestones append Living World Feed rows
//     (bounded at LIVING_FEED_CAP — the client's FEED_CAP),
//   * the director clock advances with world ticks, so `World::step()`
//     catch-up (lazy on HTTP traffic, capped at MAX_CATCHUP_TICKS) evolves
//     the Living World exactly like the ecosystem lane.
//
// Slot geometry matches the client: a slot is 8×8 cells (the default
// architecture's slot size), a district is 8×8 slots. The server's director
// draws are its own deterministic stream — no cross-side parity claim: the
// client re-derives its own cast/director locally and de-duplicates hydrated
// entries by id on arrival (ui/src/server-world.js).

/// Ledger store cap — mirrors the client's LEDGER_CAP.
pub const LEDGER_CAP: usize = 512;
/// Living World Feed cap — mirrors the client's FEED_CAP.
pub const LIVING_FEED_CAP: usize = 160;
/// Director proposal history cap (client `HISTORY_CAP`).
const DIRECTOR_HISTORY_CAP: usize = 8;
/// First proposal delay (director-clock ticks) — client FIRST_DELAY_*.
const FIRST_DELAY_MIN_TICKS: u64 = 70;
const FIRST_DELAY_MAX_TICKS: u64 = 160;
/// Gap between proposals — client GAP_MIN/GAP_MAX.
const GAP_MIN_TICKS: u64 = 140;
const GAP_MAX_TICKS: u64 = 340;
/// Retry delay after a lane found nothing actionable (client SKIP_RETRY).
const SKIP_RETRY_TICKS: u64 = 60;
/// Weather-front duration range — client FRONT_MIN/FRONT_MAX.
const FRONT_MIN_TICKS: u64 = 220;
const FRONT_MAX_TICKS: u64 = 480;
/// Calm window between fronts (worm#202): drawn per front expiry — the next
/// WEATHER_FRONT proposal waits until the director clock passes this, so
/// repairs and clear weather are visible between events. Client
/// FRONT_COOLDOWN_MIN/MAX_TICKS.
const FRONT_COOLDOWN_MIN_TICKS: u64 = 1400;
const FRONT_COOLDOWN_MAX_TICKS: u64 = 2800;
/// Cells per ledger slot / slots per district (default architecture: slot 8).
const SLOT_CELLS: i32 = 8;
const DISTRICT_SPAN: i32 = 8;
/// Per-district caps — client MAX_DISTRICT_BUILT/DAMAGED/COATED.
const MAX_DISTRICT_BUILT: u32 = 8;
const MAX_DISTRICT_DAMAGED: u32 = 6;
const MAX_DISTRICT_COATED: u32 = 12;
/// Director build window: ±4 slots around the focus slot (client RADIUS).
const DIRECTOR_RADIUS_SLOTS: i32 = 4;
/// Maturation ring: ±8 slots around the focus district (client RING_SLOTS).
const MATURATION_RING_SLOTS: i32 = 8;
/// Districts inspected per maturation proposal (client MATURATION_SCAN_CAP).
const MATURATION_SCAN_CAP: usize = 4;
/// Construction-candidate density: part-per-thousand of window slots
/// (client BUILD_CANDIDATE_PPM).
const BUILD_CANDIDATE_PPM: u32 = 260;
/// Coat-lane cadence while a front is active (ticks).
const COAT_EVERY_TICKS: u64 = 30;
/// Peak-damage cadence during peak fronts (ticks).
const PEAK_DAMAGE_EVERY_TICKS: u64 = 150;
/// Peak-front onset impact burst (worm#202): a major front chips this many
/// undamaged built slots when it fires — the consequential blow on top of
/// the trickle lane. Client PEAK_IMPACT_* constants.
const PEAK_IMPACT_STORM: usize = 3;
const PEAK_IMPACT_SNOWSTORM: usize = 4;
const PEAK_IMPACT_HURRICANE: usize = 5;
/// Salt for the impact-burst slot ranking (client PEAK_IMPACT_SALT).
const PEAK_IMPACT_SALT: i32 = 0x2b7f41d9;
/// Resident wander radius around home (Chebyshev cells).
const HOME_RADIUS: i32 = 26;
/// Resident visit check cadence + cooldown (world ticks ≈ 2 s / 3 min at the
/// 19 Hz server cadence — the client's millisecond clocks scale to ticks).
const VISIT_CHECK_EVERY: i64 = 40;
const VISIT_COOLDOWN_TICKS: i64 = 3600;
/// Investigated-entry id cap per resident (server-side simplification of the
/// client's 32-entry list — enough to stop re-investigating hot spots).
const INVESTIGATED_CAP: usize = 8;
/// Salt for the Living World RNG stream (independent of the food RNG).
const LIVING_SALT: i32 = 0x51d5eed1;
/// Build/mature candidate salts — mirror the client's DIRECTOR_BUILD_SALT /
/// DIRECTOR_MATURE_SALT so candidate density feels the same on both sides.
const BUILD_SALT: i32 = 0x2f6a91c3;
const MATURE_SALT: i32 = 0x71a35c09;
/// Front weather pool — the subset of client weathers the coat plans cover.
const FRONT_WEATHER: [&str; 9] = [
    "RAIN", "SNOW", "SNOWSTORM", "STORM", "HURRICANE", "PETALS", "ASHFALL", "WETFOG", "LAVARAIN",
];

/// One ledger entry. The client's wire shape is `{v, id, kind, sx, sy, t,
/// seed, data, seq}`; the checkpoint stores the flat fields and the snapshot
/// re-materializes the wire shape for hydration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerEntry {
    pub id: String,
    /// CONSTRUCT | DAMAGE | COLLAPSE | REPAIR | COAT (client MUTATION_KINDS).
    pub kind: String,
    pub sx: i32,
    pub sy: i32,
    /// Director-clock tick at append (client `t` — metadata only).
    pub t: u64,
    /// Store-assigned sequence (residents' seenSeq high-water rides on it).
    pub seq: u64,
    /// CONSTRUCT blueprint id (None ⇒ the client resolves one deterministically).
    #[serde(default)]
    pub bp: Option<String>,
    /// DAMAGE amount (1; 0 for other kinds).
    #[serde(default)]
    pub amount: u8,
    /// COAT surface: water | snow | petals | ash | scorch (client COAT_SURFACES).
    #[serde(default)]
    pub surface: Option<String>,
    /// COAT depth 0..=1 (0 = removal tombstone).
    #[serde(default)]
    pub depth: f64,
}

/// Derived per-slot mark — the fold the client's `slotState()` performs, kept
/// incrementally server-side so director targeting never re-folds the log.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SlotMark {
    pub built: bool,
    pub damaged: bool,
    #[serde(default)]
    pub coat: Option<String>,
}

/// One Living World Feed row (becomes a client chronicle event on hydration).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeedRow {
    pub id: String,
    /// World tick at append.
    pub tick: u64,
    pub kind: String,
    pub x: i32,
    pub y: i32,
    /// Wall-clock ms at append — display metadata for the client's feed stamp
    /// (never geometry; excluded from same-seed checkpoint equality like
    /// `wall_ms`).
    pub wall_ms: u64,
    #[serde(default)]
    pub bp: Option<String>,
    #[serde(default)]
    pub district: Option<String>,
    #[serde(default)]
    pub weather: Option<String>,
    #[serde(default)]
    pub resident: Option<String>,
    #[serde(default)]
    pub archetype: Option<String>,
    #[serde(default)]
    pub milestone: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
    /// Journal entry provenance ("llm" | "template") for WORLD_JOURNAL rows.
    #[serde(default)]
    pub source: Option<String>,
}

/// An active weather front (client director front).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Front {
    pub weather: String,
    pub baseline: String,
    pub starts_at: u64,
    pub ends_at: u64,
}

/// One director proposal (history ring).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Proposal {
    pub lane: String,
    pub t: u64,
    #[serde(default)]
    pub sx: Option<i32>,
    #[serde(default)]
    pub sy: Option<i32>,
    #[serde(default)]
    pub bp: Option<String>,
    #[serde(default)]
    pub weather: Option<String>,
    #[serde(default)]
    pub district: Option<String>,
}

/// Autonomous director clock + lane state.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirectorState {
    pub clock: u64,
    pub next_at: u64,
    pub count: u64,
    pub skipped: u64,
    #[serde(default)]
    pub front: Option<Front>,
    pub history: Vec<Proposal>,
}

/// A Named NPC Resident (server witness cast — the client re-casts its own
/// themed roster locally; see `cast_residents`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Resident {
    pub id: u8,
    pub name: String,
    /// HERO | VILLAIN | KEEPER | ANOMALY.
    pub archetype: String,
    pub x: i32,
    pub y: i32,
    pub home_x: i32,
    pub home_y: i32,
    /// Heading 0=N 1=E 2=S 3=W (client DIRS).
    pub dir_idx: u8,
    /// IDLE | WANDER | SHELTER | INVESTIGATE | VISIT.
    pub state: String,
    /// CALM | CURIOUS | DELIGHTED | ALARMED.
    pub mood: String,
    pub visited: u64,
    pub sheltered: bool,
    pub last_visit_tick: i64,
    #[serde(default)]
    pub target: Option<(i32, i32)>,
    #[serde(default)]
    pub target_kind: Option<String>,
    #[serde(default)]
    pub target_entry_id: Option<String>,
    #[serde(default)]
    pub investigated: Vec<String>,
}

/// The full Living World state (checkpointed + served).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LivingWorld {
    pub ledger: Vec<LedgerEntry>,
    pub feed: Vec<FeedRow>,
    pub director: DirectorState,
    pub residents: Vec<Resident>,
    /// Derived slot marks keyed "sx,sy" (BTreeMap ⇒ deterministic order).
    pub marks: BTreeMap<String, SlotMark>,
    /// Living World RNG stream (director draws, coats, wander).
    pub rng: Rng,
    /// Highest ledger seq residents have reacted to (client seenSeq).
    pub seen_seq: u64,
    pub next_entry_seq: u64,
    pub feed_seq: u64,
    pub coat_cd: u64,
    pub damage_cd: u64,
    /// Calm window (worm#202): no WEATHER_FRONT proposal fires before this
    /// director clock tick; armed on every front expiry. Additive
    /// serde(default) field — pre-#202 v2 checkpoints parse with 0 (ready),
    /// so no CHECKPOINT_VERSION bump is needed.
    #[serde(default)]
    pub front_cooldown_until: u64,
    /// NPC World Journal cache (worm#112): the once-per-world-day entry ring
    /// + cooldown bookkeeping. Additive serde(default) field — pre-#112 v2
    /// checkpoints parse with a default journal, so no CHECKPOINT_VERSION
    /// bump is needed.
    #[serde(default)]
    pub journal: world_journal::JournalState,
    /// Bounded landmark project (worm#174, epic H leaf 2): the H1 landmark
    /// clock state for this world, checkpointed in the existing world JSON
    /// and served as the bounded `living.landmark` snapshot block. `None`
    /// for themes without an activated profile (`landmark::landmark_profile_for`
    /// — CYBER first) and for pre-#174 v2 checkpoints (additive serde(default)
    /// field, so no CHECKPOINT_VERSION bump is needed); such worlds genesis
    /// the project at first observation with elapsed starting from zero —
    /// never reinitialized from time before the feature existed.
    #[serde(default)]
    pub landmark: Option<landmark::LandmarkState>,
    /// Stable work rotation (worm#176, epic H leaf 4): how many landmark
    /// outcomes this world has recorded. The on-duty resident is the cast
    /// scanned forward from `work_rotation % len` for the first eligible
    /// one — deterministic, off the existing resident state, never from
    /// worm proximity and never a new RNG draw. Additive serde(default):
    /// pre-#176 v2 checkpoints parse with 0 (rotation starts at the cast
    /// head), so no CHECKPOINT_VERSION bump is needed.
    #[serde(default)]
    pub work_rotation: u64,
    /// Ticks left in a capped VILLAIN diversion delay (worm#176): while
    /// nonzero, each tick withholds the landmark's elapsed (the reducer's
    /// zero-elapsed no-op freezes the site for a bounded window). Bounded
    /// by `LANDMARK_DIVERSION_DELAY_TICKS` and armed at most once per
    /// cycle, so progress always resumes — no repeated-delay deadlock.
    /// Additive serde(default) field; pre-#176 blobs parse with 0.
    #[serde(default)]
    pub landmark_delay_ticks: u64,
    /// Cycle at which the last VILLAIN shipment diversion landed (worm#176):
    /// at most one diversion per cycle (`0` = never). The once-per-cycle
    /// gate is what bounds the delay and keeps a diverted site causal.
    /// Additive serde(default) field; pre-#176 blobs parse with 0.
    #[serde(default)]
    pub diverted_cycle: u64,
    /// Cycle at which the last ANOMALY odd detail landed (worm#176): at most
    /// one harmless oddity per cycle (`0` = never). Additive serde(default)
    /// field; pre-#176 blobs parse with 0.
    #[serde(default)]
    pub odd_detail_cycle: u64,
}

impl LivingWorld {
    /// Fresh Living World state for a new world: deterministic cast + first
    /// proposal delay drawn from the Living World RNG stream.
    pub fn new(seed: i32, theme: &str, focus: (i32, i32)) -> Self {
        let mut rng = Rng::new(seed ^ LIVING_SALT);
        let first = (FIRST_DELAY_MIN_TICKS as f64
            + rng.next_f64() * (FIRST_DELAY_MAX_TICKS - FIRST_DELAY_MIN_TICKS) as f64)
            .round() as u64;
        Self {
            ledger: Vec::new(),
            feed: Vec::new(),
            director: DirectorState {
                clock: 0,
                next_at: first,
                count: 0,
                skipped: 0,
                front: None,
                history: Vec::new(),
            },
            residents: cast_residents(seed, theme, focus),
            marks: BTreeMap::new(),
            rng,
            seen_seq: 0,
            next_entry_seq: 0,
            feed_seq: 0,
            coat_cd: 0,
            damage_cd: 0,
            front_cooldown_until: 0,
            journal: Default::default(),
            // Landmark project (worm#174): genesis at world birth for
            // activated themes — elapsed starts from zero here, so a world
            // never carries pre-creation landmark time. Pre-#174 checkpoints
            // (no field) parse as None and genesis lazily at first tick.
            landmark: landmark::landmark_profile_for(theme)
                .map(|p| landmark::genesis(&p, theme, seed)),
            // Work-record bookkeeping (worm#176): rotation starts at the
            // cast head; no diversion or odd detail has landed yet.
            work_rotation: 0,
            landmark_delay_ticks: 0,
            diverted_cycle: 0,
            odd_detail_cycle: 0,
        }
    }
}

/// Server witness-cast archetypes (client ARCHETYPE_IDS order).
const CAST_ARCHETYPES: [&str; 4] = ["HERO", "VILLAIN", "KEEPER", "ANOMALY"];
/// Name pools mirroring the client's default registry pools. The client
/// re-casts per-theme rosters locally (THEME_CASTS); the headless server keeps
/// the default pools — the cast is a witness, not a rendering input.
const CAST_NAME_POOLS: [&[&str]; 4] = [
    &["Captain Meridian", "The Warden", "Solene the Steadfast", "Bram Token"],
    &["The Ash Broker", "Vex of the Short Cut", "Marrow", "The Quiet Tenant"],
    &["The Lantern Tender", "Keeper of the Moss", "Old Basalt", "The Gatekeeper"],
    &["The Uninvited Guest", "The Tourist", "Someone's Lost Mittens", "The Doubt"],
];
/// Per-archetype investigation radius (cells) — client ARCHETYPE_REGISTRY.
const CAST_INVESTIGATE_RADIUS: [i32; 4] = [16, 20, 12, 28];
/// Per-archetype visit radius (cells).
const CAST_VISIT_RADIUS: [i32; 4] = [32, 20, 44, 64];
/// Per-archetype sheltering (the ANOMALY delights in storms instead).
const CAST_SHELTERS: [bool; 4] = [true, true, true, false];

fn archetype_index(archetype: &str) -> usize {
    CAST_ARCHETYPES
        .iter()
        .position(|a| *a == archetype)
        .unwrap_or(0)
}

/// Capped VILLAIN diversion delay (worm#176): ticks whose landmark elapsed
/// is withheld after a decorative shipment is diverted — a bounded pause on
/// the site (4 ticks × 52 ms ≈ 208 ms of work). Armed at most once per
/// cycle (`diverted_cycle` gate), so a diverted site always resumes
/// progress — no repeated-delay deadlock.
const LANDMARK_DIVERSION_DELAY_TICKS: u64 = 4;

/// The ANOMALY's odd harmless details (worm#176): site-local scenery
/// curiosities it occasionally leaves behind. Picked deterministically from
/// the transition's own identity (cycle + revision) — no RNG draw, never
/// terrain, never a wander-path input. "Harmless" is the contract: nothing
/// here delays, damages, or blames.
const ODD_DETAILS: [&str; 4] = [
    "left a bolt facing the wrong way, and it looks right that way",
    "painted one brick the color of tomorrow",
    "hung a doorknob on the outside, for the view",
    "angled a shadow to point at something not there yet",
];

/// Whether a resident can be assigned site work (worm#176). Sheltered
/// residents are excluded — no credit while the weather is out — and
/// residents mid-task (INVESTIGATE/VISIT) or mid-shelter (SHELTER) are
/// unavailable; IDLE and WANDER are available. Work is assigned off the
/// existing resident state, never from worm proximity.
fn resident_available(r: &Resident) -> bool {
    !r.sheltered && matches!(r.state.as_str(), "IDLE" | "WANDER")
}

/// Stable rotation (worm#176): scan the cast forward from `start` (bounded
/// by the cast length) and return the first eligible resident's index.
/// Deterministic — no RNG, no worm proximity, no tick timing. `None` when
/// nobody is eligible: the transition proceeds ordinarily and no actor is
/// fabricated.
fn pick_work_actor(residents: &[Resident], start: u64) -> Option<usize> {
    let n = residents.len();
    if n == 0 {
        return None;
    }
    let offset = (start as usize) % n;
    (0..n)
        .map(|i| (offset + i) % n)
        .find(|idx| resident_available(&residents[*idx]))
}

/// Which real project transition a work outcome is recorded against
/// (worm#176). Derived from the reducer's own state delta — never from
/// time alone, so pure elapsed catch-up can never invent a trigger.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WorkTrigger {
    /// Cycle work complete — the quiet occupied hold begins.
    Hold,
    /// A bounded storm repair finished (scar provenance stays on the
    /// scar; a repair is never credited to villainy).
    Repair,
    /// A mid-cycle stage target was met.
    Stage,
    /// The site renewed for a new cycle.
    Renew,
}

/// FNV-1a(theme) — mirrors `default_seed` in lib.rs (kept local so world_sim
/// stays pure std).
fn theme_salt(theme: &str) -> i32 {
    let mut h: u32 = 2166136261;
    for b in theme.as_bytes() {
        h = (h ^ (*b as u32)).wrapping_mul(16777619);
    }
    h as i32
}

/// Deterministic 4-resident cast for (seed, theme): HERO/VILLAIN/KEEPER + the
/// universal ANOMALY, homed on a seeded ring around the focus (the client's
/// ringSpot construction).
fn cast_residents(seed: i32, theme: &str, focus: (i32, i32)) -> Vec<Resident> {
    let mut rng = Rng::new(seed ^ theme_salt(theme));
    let mut out = Vec::with_capacity(4);
    for (i, archetype) in CAST_ARCHETYPES.iter().enumerate() {
        let angle = rng.next_f64() * 2.0 * std::f64::consts::PI;
        let radius = 5.0 + rng.next_f64() * 11.0;
        let hx = (focus.0 as f64 + angle.cos() * radius).round() as i32;
        let hy = (focus.1 as f64 + angle.sin() * radius).round() as i32;
        let name = CAST_NAME_POOLS[i][(rng.next_f64() * 4.0) as usize & 3].to_string();
        out.push(Resident {
            id: i as u8,
            name,
            archetype: (*archetype).to_string(),
            x: hx,
            y: hy,
            home_x: hx,
            home_y: hy,
            dir_idx: (rng.next_f64() * 4.0) as u8 & 3,
            state: "IDLE".to_string(),
            mood: "CALM".to_string(),
            visited: 0,
            sheltered: false,
            last_visit_tick: -1_000_000_000,
            target: None,
            target_kind: None,
            target_entry_id: None,
            investigated: Vec::new(),
        });
    }
    out
}

/// Weather → COAT surface (mirrors WEATHER_COAT_PLANS in weather-coats.js).
fn coat_surface(weather: &str) -> Option<&'static str> {
    Some(match weather {
        "RAIN" | "STORM" | "HURRICANE" | "WETFOG" => "water",
        "SNOW" | "SNOWSTORM" => "snow",
        "PETALS" => "petals",
        "ASHFALL" => "ash",
        "LAVARAIN" | "EMBERFALL" => "scorch",
        _ => return None,
    })
}

/// Peak fronts chip structures (client plan.peak: STORM/HURRICANE/SNOWSTORM).
fn is_peak_weather(weather: &str) -> bool {
    weather == "STORM" || weather == "HURRICANE" || weather == "SNOWSTORM"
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
    /// Living World bridge state (worm#111): mutation ledger, director clock,
    /// resident cast, feed and derived slot marks. Checkpointed — this is what
    /// bumped `CHECKPOINT_VERSION` to 2.
    pub living: LivingWorld,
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
    /// Landmark changed since the last checkpoint serialization (worm#174),
    /// runtime only. The route ORs this into the cached-path checkpoint
    /// condition so landmark-only changes are checkpointed explicitly —
    /// with the tick-driven elapsed design every landmark change also comes
    /// with ticks, so this is belt-and-braces for future landmark-only
    /// mutation paths. Taken (not read) at serialization time, same
    /// save-failure window as `journal_pushed`; a lost flag self-heals
    /// because the landmark replays forward from the last persisted state.
    #[serde(skip)]
    pub landmark_dirty: bool,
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
            // Placeholder — replaced right below once the worms (and thus the
            // focus anchor) exist. `LivingWorld::new` is pure, so the literal
            // still type-checks; the assignment is the real initialization.
            living: LivingWorld::new(seed, theme, (0, 0)),
            last_tick_ms: now_ms,
            wall_ms,
            last_seen_ms: now_ms,
            landmark_dirty: false,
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
        // Living World cast (worm#111): homed around the first worm's head —
        // the same anchor the client uses (focus = head). Replaces the
        // placeholder cast above with the real one.
        let focus = w
            .worms
            .first()
            .and_then(|worm| worm.body.first())
            .map(|h| (h.0, h.1))
            .unwrap_or((0, 0));
        w.living = LivingWorld::new(seed, theme, focus);
        // Arrival milestones: the client logs the same ARRIVED milestone when
        // it spawns its cast (feed rows, once per world creation).
        for r in w.living.residents.clone() {
            w.resident_milestone(&r, "ARRIVED", "takes up residence in the district");
        }
        w.sync_food();
        w
    }

    /// Deserialize a persisted checkpoint; rejects foreign schema versions so
    /// the caller can degrade to a fresh world instead of panicking.
    pub fn from_checkpoint(text: &str) -> anyhow::Result<World> {
        let mut w: World = serde_json::from_str(text)?;
        if w.v != CHECKPOINT_VERSION {
            anyhow::bail!("unsupported checkpoint version {}", w.v);
        }
        // Landmark block validation (worm#174): the persisted project must
        // match this world's theme-policy seam (version, profile name, site
        // identity). A mismatched or foreign block is dropped — the project
        // genesis-fresh at the next observed tick — while everything else
        // (cast, ledger, journal, director) is kept: a non-destructive
        // reset of one bounded block, never a destructive migration.
        if let Some(lm) = &w.living.landmark {
            let valid = lm.version == landmark::LANDMARK_VERSION
                && landmark::landmark_profile_for(&w.theme).is_some_and(|p| p.name == lm.profile)
                && lm.site.theme == w.theme
                && lm.site.seed == w.seed;
            if !valid {
                w.living.landmark = None;
            }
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
    /// eat/grow → district tally, then the Living World lanes (worm#111):
    /// director clock + weather lanes + resident routines.
    pub fn step(&mut self) {
        self.tick += 1;
        self.rehome_food();
        for i in 0..self.worms.len() {
            self.step_worm(i);
        }
        // Living World evolution rides the same tick — lazy catch-up included
        // (the director clock and residents advance with world time).
        self.step_living_director();
        // Landmark project (worm#174): after the director work, so this
        // tick's front overlap (started/expired included) is what the
        // reducer sees.
        self.step_living_landmark();
        self.step_resident_routines();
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
            // Death mutation (worm#111, client rule from game.js): a crash
            // chips the nearest built slot instead of stamping voxels —
            // COLLAPSE when the slot was already damaged (or the crash is
            // epic), DAMAGE otherwise. The client's intensity rides the crash
            // payload; the headless proxy is the worm's meal count (an "epic"
            // worm leaves a bigger ruin field), radius 1..3 cells like
            // `crashRadius`.
            let intensity = ((meals as f64) / 40.0).clamp(0.0, 1.0);
            let radius = 1 + (intensity * 2.0).round() as i32;
            if let Some(slot) = self.nearest_built_slot(head.0, head.1, radius.max(1)) {
                let damaged = self
                    .living
                    .marks
                    .get(&Self::mark_key(slot.0, slot.1))
                    .map(|m| m.damaged)
                    .unwrap_or(false);
                let kind = if damaged || intensity >= 0.75 {
                    "COLLAPSE"
                } else {
                    "DAMAGE"
                };
                self.living_append(
                    kind,
                    slot.0,
                    slot.1,
                    None,
                    if kind == "DAMAGE" { 1 } else { 0 },
                    None,
                    0.0,
                );
            }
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

    // -------------------------------------------------------------------------
    // Living World methods (worm#111)
    // -------------------------------------------------------------------------

    fn living_focus(&self) -> (i32, i32) {
        self.worms
            .first()
            .and_then(|w| w.body.first())
            .map(|h| (h.0, h.1))
            .unwrap_or((0, 0))
    }

    /// "sx,sy" mark key (same addressing the client ledger uses).
    fn mark_key(sx: i32, sy: i32) -> String {
        format!("{sx},{sy}")
    }

    /// District key of a slot: the fixed 8×8-slot block it belongs to.
    fn district_key(sx: i32, sy: i32) -> String {
        format!(
            "{},{}",
            sx.div_euclid(DISTRICT_SPAN),
            sy.div_euclid(DISTRICT_SPAN)
        )
    }

    fn feed_row(&self, kind: &str, x: i32, y: i32) -> FeedRow {
        FeedRow {
            id: String::new(),
            tick: self.tick,
            kind: kind.to_string(),
            x,
            y,
            wall_ms: self.wall_ms,
            bp: None,
            district: None,
            weather: None,
            resident: None,
            archetype: None,
            milestone: None,
            detail: None,
            source: None,
        }
    }

    /// Stamp a feed row id + append, enforcing LIVING_FEED_CAP (oldest evicted
    /// — the client's feed does the same).
    fn push_feed(&mut self, mut row: FeedRow) {
        let seq = self.living.feed_seq;
        self.living.feed_seq += 1;
        row.id = format!("sw-{}-fe-{}-{}", self.theme, self.living.director.clock, seq);
        self.living.feed.push(row);
        if self.living.feed.len() > LIVING_FEED_CAP {
            let excess = self.living.feed.len() - LIVING_FEED_CAP;
            self.living.feed.drain(0..excess);
        }
    }

    // -------------------------------------------------------------------------
    // NPC World Journal (worm#112) — once per world day, server-cached
    // -------------------------------------------------------------------------

    /// Journal generation plan: `Some((day, facts))` when a new entry is due
    /// (new world day + cooldown elapsed + the world has material), `None`
    /// otherwise. The facts are owned copies — safe to carry across the
    /// lock-free inference await in lib.rs.
    pub fn journal_plan(&self, wall_now_ms: u64) -> Option<(u64, world_journal::JournalFacts)> {
        if self.living.residents.is_empty() {
            return None;
        }
        let day = wall_now_ms / world_journal::WORLD_DAY_MS;
        let has_material = !self.living.ledger.is_empty();
        if !world_journal::is_due(
            &self.living.journal,
            day,
            wall_now_ms,
            has_material,
            world_journal::JOURNAL_COOLDOWN_MS,
        ) {
            return None;
        }
        let author = &self.living.residents[world_journal::author_index(
            day,
            self.living.residents.len(),
        )];
        Some((day, self.journal_facts(day, author)))
    }

    /// On-demand journal plan (explicit user click via `?journal=1`): bypasses
    /// the once-per-day and ledger-material gates so a player can trigger or
    /// refresh an entry immediately, rotating through the resident cast.
    pub fn journal_plan_forced(&self, wall_now_ms: u64) -> Option<(u64, world_journal::JournalFacts)> {
        if self.living.residents.is_empty() {
            return None;
        }
        let day = wall_now_ms / world_journal::WORLD_DAY_MS;
        let step = if self.living.journal.last_day == day {
            day.wrapping_add(self.living.journal.entries.len() as u64)
        } else {
            day
        };
        let author = &self.living.residents[world_journal::author_index(
            step,
            self.living.residents.len(),
        )];
        Some((day, self.journal_facts(day, author)))
    }

    /// Bounded prompt material: recent ledger events + resident states +
    /// world-wide mark aggregates + the active weather front.
    fn journal_facts(&self, day: u64, author: &Resident) -> world_journal::JournalFacts {
        let weather = self
            .living
            .director
            .front
            .as_ref()
            .map(|f| f.weather.clone())
            .unwrap_or_else(|| "CLEAR".to_string());
        let (mut built, mut damaged, mut coated) = (0u32, 0u32, 0u32);
        for m in self.living.marks.values() {
            built += m.built as u32;
            damaged += m.damaged as u32;
            coated += m.coat.is_some() as u32;
        }
        let events = self
            .living
            .ledger
            .iter()
            .rev()
            .take(world_journal::PROMPT_EVENT_CAP)
            .rev()
            .map(|e| world_journal::JournalEvent {
                kind: e.kind.clone(),
                sx: e.sx,
                sy: e.sy,
                surface: e.surface.clone(),
            })
            .collect();
        let residents = self
            .living
            .residents
            .iter()
            .map(|r| world_journal::JournalResident {
                name: r.name.clone(),
                archetype: r.archetype.clone(),
                mood: r.mood.clone(),
                state: r.state.clone(),
                visited: r.visited,
            })
            .collect();
        world_journal::JournalFacts {
            theme: self.theme.clone(),
            seed: self.seed,
            day,
            tick: self.tick,
            weather,
            author_name: author.name.clone(),
            author_archetype: author.archetype.clone(),
            built,
            damaged,
            coated,
            events,
            residents,
        }
    }

    /// Commit a generated entry: a WORLD_JOURNAL feed row (author name +
    /// archetype + the entry text, re-wired as `text` by feed_row_wire) and
    /// the bounded ring + cooldown bookkeeping. Re-checks the day so two
    /// instances racing the same world day cannot regress the cache.
    pub fn push_journal_entry(&mut self, entry: world_journal::JournalEntry) {
        if self.living.journal.last_day >= entry.day {
            return; // already written today
        }
        self.commit_journal_entry(entry);
    }

    /// Commit an explicit on-demand journal entry (user clicked Write Entry):
    /// appends even if today already has an entry, while never regressing
    /// `last_day`.
    pub fn push_journal_entry_forced(&mut self, entry: world_journal::JournalEntry) {
        self.commit_journal_entry(entry);
    }

    fn commit_journal_entry(&mut self, entry: world_journal::JournalEntry) {
        let author_pos = self
            .living
            .residents
            .iter()
            .find(|r| r.name == entry.author)
            .map(|r| (r.x, r.y))
            .unwrap_or_else(|| self.living_focus());
        let mut row = self.feed_row("WORLD_JOURNAL", author_pos.0, author_pos.1);
        row.wall_ms = entry.wall_ms;
        row.resident = Some(entry.author.clone());
        row.archetype = Some(entry.archetype.clone());
        row.detail = Some(entry.text.clone());
        row.source = Some(entry.source.clone());
        self.push_feed(row);
        self.living.journal.entries.push(entry);
        if self.living.journal.entries.len() > world_journal::JOURNAL_CAP {
            let excess = self.living.journal.entries.len() - world_journal::JOURNAL_CAP;
            self.living.journal.entries.drain(0..excess);
        }
        if let Some(newest) = self.living.journal.entries.last() {
            if newest.day > self.living.journal.last_day {
                self.living.journal.last_day = newest.day;
            }
            self.living.journal.last_wall_ms = newest.wall_ms;
        }
    }

    fn trim_history(&mut self) {
        if self.living.director.history.len() > DIRECTOR_HISTORY_CAP {
            let excess = self.living.director.history.len() - DIRECTOR_HISTORY_CAP;
            self.living.director.history.drain(0..excess);
        }
    }

    fn resident_milestone(&mut self, r: &Resident, milestone: &str, detail: &str) {
        let mut row = self.feed_row("RESIDENT_MILESTONE", r.x, r.y);
        row.resident = Some(r.name.clone());
        row.archetype = Some(r.archetype.clone());
        row.milestone = Some(milestone.to_string());
        row.detail = Some(detail.to_string());
        self.push_feed(row);
    }

    /// Append a ledger entry: stamp id/seq, cap the log at LEDGER_CAP and
    /// maintain the derived slot marks. Eviction re-folds the remaining log —
    /// the client's contract: evicted entries degrade resolution toward the
    /// procedural world.
    fn living_append(
        &mut self,
        kind: &str,
        sx: i32,
        sy: i32,
        bp: Option<String>,
        amount: u8,
        surface: Option<String>,
        depth: f64,
    ) {
        let seq = self.living.next_entry_seq;
        self.living.next_entry_seq += 1;
        self.living.ledger.push(LedgerEntry {
            id: format!(
                "sw-{}-{}-{}x{}-{}",
                self.theme,
                self.living.director.clock,
                sx,
                sy,
                seq
            ),
            kind: kind.to_string(),
            sx,
            sy,
            t: self.living.director.clock,
            seq,
            bp,
            amount,
            surface: surface.clone(),
            depth,
        });
        if self.living.ledger.len() > LEDGER_CAP {
            let excess = self.living.ledger.len() - LEDGER_CAP;
            self.living.ledger.drain(0..excess);
            self.rebuild_marks();
        } else {
            self.apply_mark(kind, sx, sy, surface, depth);
        }
    }

    /// Incremental mark update for one appended entry (the client's fold,
    /// slot-local: CONSTRUCT builds, DAMAGE chips, COLLAPSE clears the
    /// structure but keeps coats, REPAIR un-chips, COAT writes/removes a
    /// surface).
    fn apply_mark(&mut self, kind: &str, sx: i32, sy: i32, surface: Option<String>, depth: f64) {
        let key = Self::mark_key(sx, sy);
        let existing = self.living.marks.get(&key).cloned();
        match kind {
            "CONSTRUCT" => {
                let mut m = existing.unwrap_or_default();
                m.built = true;
                m.damaged = false;
                self.living.marks.insert(key, m);
            }
            "DAMAGE" => {
                if let Some(mut m) = existing {
                    if m.built {
                        m.damaged = true;
                        self.living.marks.insert(key, m);
                    }
                }
            }
            "COLLAPSE" => {
                if let Some(mut m) = existing {
                    m.built = false;
                    m.damaged = false;
                    if m.coat.is_none() {
                        self.living.marks.remove(&key);
                    } else {
                        self.living.marks.insert(key, m);
                    }
                }
            }
            "REPAIR" => {
                if let Some(mut m) = existing {
                    if m.damaged {
                        m.damaged = false;
                        self.living.marks.insert(key, m);
                    }
                }
            }
            "COAT" => {
                let mut m = existing.unwrap_or_default();
                match surface {
                    Some(s) if depth > 0.0 => {
                        m.coat = Some(s);
                        self.living.marks.insert(key, m);
                    }
                    _ => {
                        m.coat = None;
                        if m.built {
                            self.living.marks.insert(key, m);
                        } else {
                            self.living.marks.remove(&key);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    /// Re-fold the whole log into marks (after eviction).
    fn rebuild_marks(&mut self) {
        self.living.marks.clear();
        let ledger = std::mem::take(&mut self.living.ledger);
        for e in &ledger {
            self.apply_mark(&e.kind, e.sx, e.sy, e.surface.clone(), e.depth);
        }
        self.living.ledger = ledger;
    }

    /// Per-district aggregates from marks: (built, damaged, coated,
    /// damaged_slots). BTreeMap ⇒ deterministic key order.
    fn scan_districts(&self) -> BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)> {
        let mut out: BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)> = BTreeMap::new();
        for (key, m) in &self.living.marks {
            let mut it = key.split(',');
            let parsed: Option<(i32, i32)> = match (it.next(), it.next()) {
                (Some(a), Some(b)) => match (a.parse::<i32>(), b.parse::<i32>()) {
                    (Ok(a), Ok(b)) => Some((a, b)),
                    _ => None,
                },
                _ => None,
            };
            let (sx, sy) = match parsed {
                Some(p) => p,
                None => continue,
            };
            let e = out
                .entry(Self::district_key(sx, sy))
                .or_insert((0, 0, 0, Vec::new()));
            if m.built {
                e.0 += 1;
            }
            if m.damaged {
                e.1 += 1;
                e.3.push((sx, sy));
            }
            if m.coat.is_some() {
                e.2 += 1;
            }
        }
        out
    }

    /// Nearest built slot within `radius` Chebyshev cells of (x, y) — nearest
    /// first, ties by slot order. Server approximation of the client's
    /// footprint-rect distance: measured to the slot anchor cell.
    fn nearest_built_slot(&self, x: i32, y: i32, radius: i32) -> Option<(i32, i32)> {
        let mut best: Option<((i32, i32), i32)> = None;
        for (key, m) in &self.living.marks {
            if !m.built {
                continue;
            }
            let mut it = key.split(',');
            let parsed: Option<(i32, i32)> = match (it.next(), it.next()) {
                (Some(a), Some(b)) => match (a.parse::<i32>(), b.parse::<i32>()) {
                    (Ok(a), Ok(b)) => Some((a, b)),
                    _ => None,
                },
                _ => None,
            };
            let (sx, sy) = match parsed {
                Some(p) => p,
                None => continue,
            };
            let dist = (x - sx * SLOT_CELLS)
                .abs()
                .max((y - sy * SLOT_CELLS).abs());
            if dist > radius {
                continue;
            }
            let better = match &best {
                None => true,
                Some(((bsx, bsy), bd)) => {
                    dist < *bd || (dist == *bd && (sx < *bsx || (sx == *bsx && sy < *bsy)))
                }
            };
            if better {
                best = Some(((sx, sy), dist));
            }
        }
        best.map(|(s, _)| s)
    }

    /// worm#202 major-weather impact: chip up to `budget` undamaged built
    /// slots within the coat window of the focus — a deterministic cluster
    /// ranked by the impact salt (client weather-coats.js onset burst).
    /// Already-damaged slots are skipped: they wait for the REPAIR lane.
    fn peak_impact_burst(&mut self, focus: (i32, i32), budget: usize) {
        let fsx = focus.0.div_euclid(SLOT_CELLS);
        let fsy = focus.1.div_euclid(SLOT_CELLS);
        let mut cands: Vec<(u32, i32, i32)> = Vec::new();
        for (key, m) in &self.living.marks {
            if !m.built || m.damaged {
                continue;
            }
            let mut it = key.split(',');
            let parsed: Option<(i32, i32)> = match (it.next(), it.next()) {
                (Some(a), Some(b)) => match (a.parse::<i32>(), b.parse::<i32>()) {
                    (Ok(a), Ok(b)) => Some((a, b)),
                    _ => None,
                },
                _ => None,
            };
            let (sx, sy) = match parsed {
                Some(p) => p,
                None => continue,
            };
            if (sx - fsx).abs() > DIRECTOR_RADIUS_SLOTS || (sy - fsy).abs() > DIRECTOR_RADIUS_SLOTS
            {
                continue;
            }
            cands.push((hash_cell(self.seed ^ PEAK_IMPACT_SALT, sx, sy), sx, sy));
        }
        cands.sort(); // (rank, sx, sy) — deterministic; ties break on slot order
        for (_, sx, sy) in cands.iter().take(budget) {
            self.living_append("DAMAGE", *sx, *sy, None, 1, None, 0.0);
        }
    }

    fn nearest_monument(&self, x: i32, y: i32, radius: i32) -> Option<(i32, i32)> {
        let mut best: Option<((i32, i32), i32)> = None;
        for m in &self.monuments {
            let dist = (x - m.x).abs().max((y - m.y).abs());
            if dist > radius {
                continue;
            }
            let better = match &best {
                None => true,
                Some((_, bd)) => dist < *bd,
            };
            if better {
                best = Some(((m.x, m.y), dist));
            }
        }
        best.map(|(p, _)| p)
    }

    /// One director-clock tick: front expiry, weather lanes, proposal due.
    fn step_living_director(&mut self) {
        self.living.director.clock += 1;
        if let Some(f) = self.living.director.front.clone() {
            if self.living.director.clock >= f.ends_at {
                self.living.director.front = None;
                // worm#202 calm window: arm the drawn cooldown BEFORE the
                // proposal work below, so a scheduled front can never replace
                // one on expiry (the client's world-director.js arms the same
                // window at expiry; the drawn value differs per RNG stream —
                // the behavior is what mirrors).
                let span = (FRONT_COOLDOWN_MAX_TICKS - FRONT_COOLDOWN_MIN_TICKS) as f64;
                self.living.front_cooldown_until = self.living.director.clock
                    + (FRONT_COOLDOWN_MIN_TICKS as f64 + self.living.rng.next_f64() * span)
                        .round() as u64;
            }
        }
        self.living_weather_lanes();
        if self.living.director.clock >= self.living.director.next_at {
            self.director_propose();
        }
    }

    /// Record one bounded assignment/outcome against a real project
    /// transition (worm#176). The on-duty resident comes from a stable
    /// rotation over the existing cast, checked for shelter and current
    /// availability — never from worm proximity, and residents are never
    /// mutated (the visible crew keeps its routine and role cues). No
    /// eligible resident means no outcome and ordinary progress: the
    /// transition already happened and the reducer owns progress.
    ///
    /// Role consequences (theme-facing action keys): the hold trigger
    /// secures a hold, a finished repair is credited as a repair, the
    /// VILLAIN may divert one decorative shipment per cycle with a capped
    /// delay (active work windows only — a storm repair is never a
    /// diversion, so no storm is blamed on a villain), and the ANOMALY may
    /// leave one harmless odd detail per cycle.
    fn record_landmark_outcome(&mut self, trigger: WorkTrigger, change: &landmark::Change) {
        let Some(idx) = pick_work_actor(&self.living.residents, self.living.work_rotation) else {
            return; // No eligible cast: ordinary progress, no fabricated actor.
        };
        // The transition identity, read from the landmark state this tick
        // produced (assigned before this call) — deterministic, no clock.
        let (cycle, revision, at_ms) = match self.living.landmark.as_ref() {
            Some(lm) => (lm.cycle, lm.revision, landmark::processed_elapsed_ms(lm)),
            None => return,
        };
        // What this transition actually is (the role-neutral base).
        let mut action = match trigger {
            WorkTrigger::Hold => landmark::OutcomeAction::SecuredHold,
            WorkTrigger::Repair => landmark::OutcomeAction::CompletedRepair,
            WorkTrigger::Stage => landmark::OutcomeAction::StageComplete,
            WorkTrigger::Renew => landmark::OutcomeAction::RenewedSite,
        };
        let mut detail = match trigger {
            WorkTrigger::Hold => "secures a hold over the finished work".to_string(),
            WorkTrigger::Repair => "completes the bounded repair".to_string(),
            WorkTrigger::Stage => "sees the stage through to its target".to_string(),
            WorkTrigger::Renew => "renews the site for a new cycle".to_string(),
        };
        let mut delay_ms = 0u64;
        match self.living.residents[idx].archetype.as_str() {
            // VILLAIN: divert one decorative shipment — capped delay, at
            // most once per cycle. Never during a storm repair (the damage
            // belongs to the weather; the repair is credited as care) and
            // never during the quiet hold.
            "VILLAIN"
                if matches!(trigger, WorkTrigger::Stage | WorkTrigger::Renew)
                    && self.living.diverted_cycle != cycle =>
            {
                action = landmark::OutcomeAction::DivertedShipment;
                detail = "diverts one decorative shipment".to_string();
                delay_ms = LANDMARK_DIVERSION_DELAY_TICKS * TICK_MS;
                self.living.diverted_cycle = cycle;
                self.living.landmark_delay_ticks = LANDMARK_DIVERSION_DELAY_TICKS;
            }
            // ANOMALY: occasionally leave an odd harmless detail — any
            // trigger, at most once per cycle, deterministic from the
            // transition's own identity (no RNG draw).
            "ANOMALY" if self.living.odd_detail_cycle != cycle => {
                action = landmark::OutcomeAction::OddDetail;
                let pick = (cycle + revision) as usize % ODD_DETAILS.len();
                detail = ODD_DETAILS[pick].to_string();
                self.living.odd_detail_cycle = cycle;
            }
            _ => {}
        }
        let r = &self.living.residents[idx];
        let outcome = landmark::Outcome {
            id: format!("out:{}:{}", cycle, revision),
            action,
            detail,
            resident_id: r.id,
            resident_name: r.name.clone(),
            archetype: r.archetype.clone(),
            change_id: change.id.clone(),
            cycle,
            revision,
            at_ms,
            delay_ms,
        };
        if let Some(lm) = self.living.landmark.as_mut() {
            *lm = landmark::record_outcome(lm, outcome);
        }
        // The rotation advances only when an outcome is recorded — an
        // unavailable cast never burns a resident's turn.
        self.living.work_rotation = self.living.work_rotation.wrapping_add(1);
    }

    /// Landmark project step (worm#174): advance the bounded landmark clock
    /// by this tick's elapsed (`TICK_MS`) with the front overlap observed
    /// this tick. Tick-driven on purpose: the world's lazy advance, its two
    /// catch-up clamps and cold recovery all funnel through `step()`, so
    /// passive elapsed is accounted exactly once per interval on warm
    /// requests, cold recovery and stream-first access alike — extra viewers
    /// never add progress, and the reducer stays deterministic (no wall
    /// clock, no RNG).
    ///
    /// Front capture: the director state *after* this tick's director work —
    /// a front that started this tick is included; a front that expires this
    /// tick is not (it was active on the earlier ticks and was charged
    /// there). A front that starts and ends wholly between polls is
    /// therefore captured exactly, tick by tick, during catch-up. The front
    /// id is its director-clock `starts_at` — unique per instance because
    /// only one front runs at a time and the clock never repeats — so
    /// checkpoint round-trips keep front identity stable (the reducer's
    /// applied-front ring makes replays idempotent).
    ///
    /// Lazy genesis: a world checkpointed before this feature (no landmark
    /// block) genesis-fresh at the first observed tick with elapsed starting
    /// from zero — never reinitialized from time before the feature existed.
    ///
    /// Work recording (worm#176): after the advance, a revision bump in the
    /// reducer's own delta is a real project transition — one bounded
    /// assignment/outcome is recorded against it (stable rotation, shelter
    /// and availability checks). Pure elapsed catch-up with no transition
    /// (zero-elapsed replays, capped-gap discards, quiet work inside a
    /// stage) records no actor, and the capped VILLAIN diversion delay
    /// withholds elapsed for a bounded window (the reducer's zero-elapsed
    /// no-op freezes the site; fronts observed inside the window are
    /// captured on the first resumed tick — fronts live ≫ the cap and the
    /// applied-front ring keeps identity, so nothing is lost or doubled).
    fn step_living_landmark(&mut self) {
        let Some(profile) = landmark::landmark_profile_for(&self.theme) else {
            return; // theme-policy seam: unrelated themes stay absent
        };
        let before = match self.living.landmark.take() {
            Some(s) => s,
            None => landmark::genesis(&profile, &self.theme, self.seed),
        };
        let elapsed = if self.living.landmark_delay_ticks > 0 {
            self.living.landmark_delay_ticks -= 1;
            0 // diversion window: withhold this tick's elapsed (bounded).
        } else {
            TICK_MS
        };
        let front = self.living.director.front.as_ref().and_then(|f| {
            landmark::front_signal_of(&f.weather, f.starts_at)
        });
        let after = landmark::advance(&before, &profile, elapsed, front);
        self.commit_landmark_advance(before, after);
    }

    /// Commit a landmark advance and record the bounded work outcome for a
    /// real project transition (worm#176): a revision bump in the reducer's
    /// delta (last_change ids are deterministic and monotonic, so a reloaded
    /// world sees the persisted id and never re-records the same transition).
    /// Shared by the tick path ([`World::step_living_landmark`]) and the
    /// worm#274 force seam ([`World::force_next_landmark_event`]) so both
    /// record outcomes identically. Returns the transition change, if one
    /// landed.
    fn commit_landmark_advance(
        &mut self,
        before: landmark::LandmarkState,
        after: landmark::LandmarkState,
    ) -> Option<landmark::Change> {
        let transition = match (&before.last_change, &after.last_change) {
            (b, a) if b.as_ref().map(|c| &c.id) != a.as_ref().map(|c| &c.id) => a.clone(),
            _ => None,
        };
        let trigger = transition.as_ref().map(|change| {
            if change.kind == landmark::ChangeKind::Repair {
                WorkTrigger::Repair
            } else if change.kind == landmark::ChangeKind::Renewal {
                WorkTrigger::Renew
            } else if after.phase == landmark::Phase::Holding {
                // Cycle-complete stage bump: the quiet occupied hold begins.
                WorkTrigger::Hold
            } else {
                WorkTrigger::Stage
            }
        });
        self.living.landmark = Some(after);
        self.landmark_dirty = true;
        // Record after the state is in place: the bounded ring lives inside
        // the landmark itself, so the outcome must ride the state that is
        // actually being kept (the rotation and cycle gates live on the
        // living world alongside it).
        if let Some(trigger) = trigger {
            if let Some(change) = transition.as_ref() {
                self.record_landmark_outcome(trigger, change);
            }
        }
        transition
    }

    /// worm#274: force a weather front right now (debug/harness seam). This
    /// bypasses the calm window and the director's RNG draw — the front is
    /// placed at the current director clock with the natural maximum duration
    /// ([`FRONT_MAX_TICKS`]), replacing any active front. The peak-front onset
    /// chip cluster is intentionally NOT applied here: this seam demonstrates
    /// the landmark weather effects and the ambient coat lane (both driven by
    /// `director.front` on subsequent ticks), not the director's autonomous
    /// onset burst. Returns `Err` for weather outside the [`FRONT_WEATHER`]
    /// pool.
    pub fn force_front(&mut self, weather: &str) -> Result<Front, String> {
        if !FRONT_WEATHER.contains(&weather) {
            return Err(format!("unknown front weather '{weather}'"));
        }
        let clock = self.living.director.clock;
        let front = Front {
            weather: weather.to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: clock,
            ends_at: clock + FRONT_MAX_TICKS,
        };
        self.living.director.front = Some(front.clone());
        // Chronicle + history mirror the autonomous path (exec_front) so the
        // spectator feed and director history stay honest about the front.
        let mut row = self.feed_row("WORLD_FRONT", 0, 0);
        row.weather = Some(weather.to_string());
        self.push_feed(row);
        self.living.director.history.push(Proposal {
            lane: "WEATHER_FRONT".to_string(),
            t: clock,
            sx: None,
            sy: None,
            bp: None,
            weather: Some(weather.to_string()),
            district: None,
        });
        self.trim_history();
        Ok(front)
    }

    /// worm#274: force the landmark's next visible change right now
    /// (debug/harness seam). Advances ONLY the landmark clock by the exact
    /// milliseconds until the next revision-bumping transition (stage
    /// completion, repair, or renewal) via [`landmark::ms_to_next_change`] and
    /// the chunk-invariant reducer — the result is identical to stepping the
    /// world there in ticks, but it never touches the wall clock or the worm
    /// simulation. The real outcome is recorded through the same
    /// rotation/shelter gates as the tick path. Returns the change that landed,
    /// or `None` if the theme has no landmark (or nothing advanced).
    pub fn force_next_landmark_event(&mut self) -> Option<landmark::Change> {
        let profile = landmark::landmark_profile_for(&self.theme)?;
        let before = match self.living.landmark.take() {
            Some(s) => s,
            None => landmark::genesis(&profile, &self.theme, self.seed),
        };
        let ms = landmark::ms_to_next_change(&before, &profile);
        let front = self.living.director.front.as_ref().and_then(|f| {
            landmark::front_signal_of(&f.weather, f.starts_at)
        });
        let after = landmark::advance(&before, &profile, ms, front);
        self.commit_landmark_advance(before, after)
    }

    /// Coat + peak-damage lanes while a front is active (bounded writes —
    /// the headless mirror of the client's weather-coats driver).
    fn living_weather_lanes(&mut self) {
        let front = match self.living.director.front.clone() {
            Some(f) => f,
            None => return,
        };
        let focus = self.living_focus();
        let fsx = focus.0.div_euclid(SLOT_CELLS);
        let fsy = focus.1.div_euclid(SLOT_CELLS);
        let scan = self.scan_districts();
        let dk = Self::district_key(fsx, fsy);
        let (_, damaged, coated, _) = scan.get(&dk).cloned().unwrap_or((0, 0, 0, Vec::new()));
        // Coat lane: one bounded write every COAT_EVERY_TICKS while the
        // district is below its coat cap.
        self.living.coat_cd = self.living.coat_cd.saturating_sub(1);
        if self.living.coat_cd == 0 {
            self.living.coat_cd = COAT_EVERY_TICKS;
            if coated < MAX_DISTRICT_COATED {
                if let Some(surface) = coat_surface(&front.weather) {
                    let span = (2 * DIRECTOR_RADIUS_SLOTS + 1) as f64;
                    let sx =
                        fsx + (self.living.rng.next_f64() * span) as i32 - DIRECTOR_RADIUS_SLOTS;
                    let sy =
                        fsy + (self.living.rng.next_f64() * span) as i32 - DIRECTOR_RADIUS_SLOTS;
                    self.living_append("COAT", sx, sy, None, 0, Some(surface.to_string()), 0.5);
                }
            }
        }
        // Peak-damage lane: chip one built slot per cooldown during peak
        // fronts (client plan.peak: STORM/HURRICANE).
        if is_peak_weather(&front.weather) {
            self.living.damage_cd = self.living.damage_cd.saturating_sub(1);
            if self.living.damage_cd == 0 {
                self.living.damage_cd = PEAK_DAMAGE_EVERY_TICKS;
                if damaged < MAX_DISTRICT_DAMAGED {
                    if let Some(slot) = self.nearest_built_slot(
                        focus.0,
                        focus.1,
                        (DIRECTOR_RADIUS_SLOTS + 2) * SLOT_CELLS,
                    ) {
                        self.living_append("DAMAGE", slot.0, slot.1, None, 1, None, 0.0);
                    }
                }
            }
        }
    }

    /// Fire one director proposal: weighted lane draw among ACTIONABLE lanes
    /// (client LANE_WEIGHTS + repair tilt), then execute it.
    fn director_propose(&mut self) {
        let focus = self.living_focus();
        let scan = self.scan_districts();
        let total_damaged: u32 = scan.values().map(|d| d.1).sum();
        // Actionability pre-checks — a lane with nothing to do never draws.
        let construct_cands = self.build_candidates(focus, &scan);
        let repair_ok = total_damaged > 0;
        let front_ok = !self.front_candidates(focus, &scan).is_empty();
        let mature_ok = self
            .maturation_ranks(focus, &scan)
            .iter()
            .any(|(_, _, _, built, _)| *built < MAX_DISTRICT_BUILT);
        let mut lanes: Vec<(&str, f64)> = Vec::new();
        if !construct_cands.is_empty() {
            lanes.push(("CONSTRUCT", 3.0));
        }
        if repair_ok {
            // Client: REPAIR weight += min(6, damagedTotal).
            lanes.push(("REPAIR", 2.0 + (total_damaged.min(6)) as f64));
        }
        if front_ok {
            lanes.push(("WEATHER_FRONT", 2.0));
        }
        if mature_ok {
            lanes.push(("MATURATION", 3.0));
        }
        if lanes.is_empty() {
            // Nothing actionable — retry shortly (client SKIP_RETRY).
            self.living.director.skipped += 1;
            self.living.director.next_at = self.living.director.clock + SKIP_RETRY_TICKS;
            return;
        }
        let total: f64 = lanes.iter().map(|(_, w)| *w).sum();
        let mut roll = self.living.rng.next_f64() * total;
        let mut lane = lanes[lanes.len() - 1].0; // float edge ⇒ last
        for (name, w) in &lanes {
            roll -= w;
            if roll < 0.0 {
                lane = name;
                break;
            }
        }
        let fired = match lane {
            "CONSTRUCT" => self.exec_construct(&construct_cands),
            "REPAIR" => self.exec_repair(&scan),
            "WEATHER_FRONT" => self.exec_front(focus, &scan),
            _ => self.exec_maturation(focus, &scan),
        };
        if fired {
            self.living.director.count += 1;
            self.living.director.next_at = self.living.director.clock
                + (GAP_MIN_TICKS as f64
                    + self.living.rng.next_f64() * (GAP_MAX_TICKS - GAP_MIN_TICKS) as f64)
                    .round() as u64;
        } else {
            self.living.director.skipped += 1;
            self.living.director.next_at = self.living.director.clock + SKIP_RETRY_TICKS;
        }
    }

    /// Construction candidates: window slots that pass the density gate, are
    /// not already built, and whose district is below the built cap. (The
    /// client additionally skips authored downtown cores; the server can't
    /// enumerate those — a CONSTRUCT there hydrates harmlessly under the
    /// authored structure because the client fold never touches author cores.)
    fn build_candidates(
        &self,
        focus: (i32, i32),
        scan: &BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)>,
    ) -> Vec<(i32, i32)> {
        let fsx = focus.0.div_euclid(SLOT_CELLS);
        let fsy = focus.1.div_euclid(SLOT_CELLS);
        let mut cands = Vec::new();
        for sy in fsy - DIRECTOR_RADIUS_SLOTS..=fsy + DIRECTOR_RADIUS_SLOTS {
            for sx in fsx - DIRECTOR_RADIUS_SLOTS..=fsx + DIRECTOR_RADIUS_SLOTS {
                let dk = Self::district_key(sx, sy);
                if let Some(d) = scan.get(&dk) {
                    if d.0 >= MAX_DISTRICT_BUILT {
                        continue;
                    }
                }
                if hash_cell(self.seed ^ BUILD_SALT, sx, sy) % 1000 >= BUILD_CANDIDATE_PPM {
                    continue;
                }
                let key = Self::mark_key(sx, sy);
                if let Some(m) = self.living.marks.get(&key) {
                    if m.built {
                        continue;
                    }
                }
                cands.push((sx, sy));
            }
        }
        cands
    }

    /// Weather-front candidates: the pool minus gated weathers (fully coated
    /// district ⇒ none; damaged-cap district ⇒ non-peak only).
    fn front_candidates(
        &self,
        focus: (i32, i32),
        scan: &BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)>,
    ) -> Vec<&'static str> {
        if self.living.director.front.is_some() {
            return Vec::new();
        }
        // worm#202: the calm window withholds scheduled fronts until it
        // elapses (the client's force() debug seam has no server counterpart).
        if self.living.director.clock < self.living.front_cooldown_until {
            return Vec::new();
        }
        let fsx = focus.0.div_euclid(SLOT_CELLS);
        let fsy = focus.1.div_euclid(SLOT_CELLS);
        let dk = Self::district_key(fsx, fsy);
        let (_, damaged, coated, _) = scan.get(&dk).cloned().unwrap_or((0, 0, 0, Vec::new()));
        if coated >= MAX_DISTRICT_COATED {
            return Vec::new();
        }
        let mut out = Vec::new();
        for w in FRONT_WEATHER {
            if damaged >= MAX_DISTRICT_DAMAGED && !is_peak_weather(w) {
                continue;
            }
            out.push(w);
        }
        out
    }

    /// Maturation candidates: ring districts ranked by (built desc, jitter
    /// desc, dx asc, dy asc) — the client's execMature ordering.
    fn maturation_ranks(
        &self,
        focus: (i32, i32),
        scan: &BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)>,
    ) -> Vec<(String, i32, i32, u32, i32)> {
        let fsx = focus.0.div_euclid(SLOT_CELLS);
        let fsy = focus.1.div_euclid(SLOT_CELLS);
        let x0 = (fsx - MATURATION_RING_SLOTS).div_euclid(DISTRICT_SPAN);
        let x1 = (fsx + MATURATION_RING_SLOTS).div_euclid(DISTRICT_SPAN);
        let y0 = (fsy - MATURATION_RING_SLOTS).div_euclid(DISTRICT_SPAN);
        let y1 = (fsy + MATURATION_RING_SLOTS).div_euclid(DISTRICT_SPAN);
        let mut out: Vec<(String, i32, i32, u32, i32)> = Vec::new();
        for dy in y0..=y1 {
            for dx in x0..=x1 {
                let dk = format!("{dx},{dy}");
                let built = scan.get(&dk).map(|d| d.0).unwrap_or(0);
                if built >= MAX_DISTRICT_BUILT {
                    continue;
                }
                let jitter = (hash_cell(self.seed ^ MATURE_SALT, dx, dy) % 1000) as i32;
                out.push((dk, dx, dy, built, jitter));
            }
        }
        out.sort_by(|a, b| {
            b.3
                .cmp(&a.3)
                .then(b.4.cmp(&a.4))
                .then(a.1.cmp(&b.1))
                .then(a.2.cmp(&b.2))
        });
        out
    }

    fn exec_construct(&mut self, cands: &[(i32, i32)]) -> bool {
        if cands.is_empty() {
            return false;
        }
        let idx = ((self.living.rng.next_f64() * cands.len() as f64) as usize).min(cands.len() - 1);
        let (sx, sy) = cands[idx];
        let cx = sx * SLOT_CELLS + SLOT_CELLS / 2;
        let cy = sy * SLOT_CELLS + SLOT_CELLS / 2;
        let dk = Self::district_key(sx, sy);
        // bp: None ⇒ the client resolves the blueprint deterministically.
        self.living_append("CONSTRUCT", sx, sy, None, 0, None, 0.0);
        let mut row = self.feed_row("WORLD_BUILD", cx, cy);
        row.bp = Some(String::new());
        row.district = Some(dk.clone());
        self.push_feed(row);
        self.living.director.history.push(Proposal {
            lane: "CONSTRUCT".to_string(),
            t: self.living.director.clock,
            sx: Some(sx),
            sy: Some(sy),
            bp: None,
            weather: None,
            district: Some(dk),
        });
        self.trim_history();
        true
    }

    fn exec_repair(&mut self, scan: &BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)>) -> bool {
        // District with the most damaged slots (ties ⇒ lowest key —
        // BTreeMap order, like the client's sorted-key scan).
        let mut best: Option<(String, Vec<(i32, i32)>)> = None;
        for (dk, d) in scan {
            if d.3.is_empty() {
                continue;
            }
            let better = match &best {
                None => true,
                Some((_, slots)) => d.3.len() > slots.len(),
            };
            if better {
                best = Some((dk.clone(), d.3.clone()));
            }
        }
        let (dk, slots) = match best {
            Some(b) => b,
            None => return false,
        };
        let idx = ((self.living.rng.next_f64() * slots.len() as f64) as usize).min(slots.len() - 1);
        let (sx, sy) = slots[idx];
        let cx = sx * SLOT_CELLS + SLOT_CELLS / 2;
        let cy = sy * SLOT_CELLS + SLOT_CELLS / 2;
        self.living_append("REPAIR", sx, sy, None, 0, None, 0.0);
        let mut row = self.feed_row("WORLD_REPAIR", cx, cy);
        row.district = Some(dk.clone());
        self.push_feed(row);
        self.living.director.history.push(Proposal {
            lane: "REPAIR".to_string(),
            t: self.living.director.clock,
            sx: Some(sx),
            sy: Some(sy),
            bp: None,
            weather: None,
            district: Some(dk),
        });
        self.trim_history();
        true
    }

    fn exec_front(
        &mut self,
        focus: (i32, i32),
        scan: &BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)>,
    ) -> bool {
        let cands = self.front_candidates(focus, scan);
        if cands.is_empty() {
            return false;
        }
        let idx = ((self.living.rng.next_f64() * cands.len() as f64) as usize).min(cands.len() - 1);
        let weather = cands[idx].to_string();
        let duration = (FRONT_MIN_TICKS as f64
            + self.living.rng.next_f64() * (FRONT_MAX_TICKS - FRONT_MIN_TICKS) as f64)
            .round() as u64;
        let clock = self.living.director.clock;
        self.living.director.front = Some(Front {
            weather: weather.clone(),
            baseline: "CLEAR".to_string(),
            starts_at: clock,
            ends_at: clock + duration,
        });
        let mut row = self.feed_row("WORLD_FRONT", focus.0, focus.1);
        row.weather = Some(weather.clone());
        self.push_feed(row);
        let dk = Self::district_key(focus.0.div_euclid(SLOT_CELLS), focus.1.div_euclid(SLOT_CELLS));
        self.living.director.history.push(Proposal {
            lane: "WEATHER_FRONT".to_string(),
            t: clock,
            sx: None,
            sy: None,
            bp: None,
            weather: Some(weather.clone()),
            district: Some(dk),
        });
        // worm#202 major-weather impact: a peak front's onset chips a bounded
        // cluster of undamaged built slots around the focus (the client's
        // coat-driver onset burst mirrors this).
        if is_peak_weather(&weather) {
            let budget = match weather.as_str() {
                "HURRICANE" => PEAK_IMPACT_HURRICANE,
                "SNOWSTORM" => PEAK_IMPACT_SNOWSTORM,
                _ => PEAK_IMPACT_STORM,
            };
            self.peak_impact_burst(focus, budget);
        }
        self.trim_history();
        true
    }

    fn exec_maturation(
        &mut self,
        focus: (i32, i32),
        scan: &BTreeMap<String, (u32, u32, u32, Vec<(i32, i32)>)>,
    ) -> bool {
        let ranks = self.maturation_ranks(focus, scan);
        // Scan the top-ranked districts for an empty slot (client
        // MATURATION_SCAN_CAP).
        let mut empties: Vec<(i32, i32)> = Vec::new();
        let mut dk_best = String::new();
        for (dk, dx, dy, _, _) in ranks.iter().take(MATURATION_SCAN_CAP) {
            let mut found = Vec::new();
            for sy in dy * DISTRICT_SPAN..(dy + 1) * DISTRICT_SPAN {
                for sx in dx * DISTRICT_SPAN..(dx + 1) * DISTRICT_SPAN {
                    let key = Self::mark_key(sx, sy);
                    if let Some(m) = self.living.marks.get(&key) {
                        if m.built {
                            continue;
                        }
                    }
                    found.push((sx, sy));
                }
            }
            if !found.is_empty() {
                dk_best = dk.clone();
                empties = found;
                break;
            }
        }
        if empties.is_empty() {
            return false;
        }
        let idx = ((self.living.rng.next_f64() * empties.len() as f64) as usize).min(empties.len() - 1);
        let (sx, sy) = empties[idx];
        let cx = sx * SLOT_CELLS + SLOT_CELLS / 2;
        let cy = sy * SLOT_CELLS + SLOT_CELLS / 2;
        self.living_append("CONSTRUCT", sx, sy, None, 0, None, 0.0);
        let mut row = self.feed_row("WORLD_MATURE", cx, cy);
        row.bp = Some(String::new());
        row.district = Some(dk_best.clone());
        self.push_feed(row);
        self.living.director.history.push(Proposal {
            lane: "MATURATION".to_string(),
            t: self.living.director.clock,
            sx: Some(sx),
            sy: Some(sy),
            bp: None,
            weather: None,
            district: Some(dk_best),
        });
        self.trim_history();
        true
    }

    /// Resident routines: the client's priority ladder (SHELTER →
    /// INVESTIGATE → VISIT → IDLE/WANDER), headless-mirrored per world tick.
    fn step_resident_routines(&mut self) {
        // Forward-only reaction window: CONSTRUCT entries appended since the
        // last high-water seq (client seenSeq contract).
        let new_constructs: Vec<(String, i32, i32)> = self
            .living
            .ledger
            .iter()
            .filter(|e| e.kind == "CONSTRUCT" && e.seq > self.living.seen_seq)
            .map(|e| (e.id.clone(), e.sx, e.sy))
            .collect();
        if let Some(last) = self.living.ledger.last() {
            if last.seq > self.living.seen_seq {
                self.living.seen_seq = last.seq;
            }
        }
        let weather = self
            .living
            .director
            .front
            .as_ref()
            .map(|f| f.weather.clone())
            .unwrap_or_else(|| "CLEAR".to_string());
        let shelter_weather =
            weather == "STORM" || weather == "HURRICANE" || weather == "SNOWSTORM";
        let tick = self.tick as i64;
        for i in 0..self.living.residents.len() {
            self.step_resident(i, &new_constructs, &weather, shelter_weather, tick);
        }
    }

    /// Greedy one-cell step toward the resident's target (client
    /// stepToward). Returns true on arrival.
    fn resident_step_toward(r: &mut Resident) -> bool {
        let (tx, ty) = match r.target {
            Some(t) => t,
            None => return true,
        };
        let dx = tx - r.x;
        let dy = ty - r.y;
        if dx == 0 && dy == 0 {
            return true;
        }
        if dx.abs() >= dy.abs() {
            r.x += if dx > 0 { 1 } else { -1 };
            r.dir_idx = if dx > 0 { 0 } else { 2 };
        } else {
            r.y += if dy > 0 { 1 } else { -1 };
            r.dir_idx = if dy > 0 { 1 } else { 3 };
        }
        r.x == tx && r.y == ty
    }

    fn step_resident(
        &mut self,
        idx: usize,
        new_constructs: &[(String, i32, i32)],
        weather: &str,
        shelter_weather: bool,
        tick: i64,
    ) {
        let mut r = self.living.residents[idx].clone();
        let a = archetype_index(&r.archetype);
        let at_home = r.x == r.home_x && r.y == r.home_y;

        // 1) SHELTER — storms call everyone home except the ANOMALY.
        if shelter_weather && CAST_SHELTERS[a] {
            if at_home && !r.sheltered {
                r.sheltered = true;
                r.state = "SHELTER".to_string();
                r.mood = "ALARMED".to_string();
                r.target = None;
                r.target_kind = None;
                self.resident_milestone(
                    &r,
                    "SHELTERED",
                    &format!("was already home when the {} sounded", weather.to_lowercase()),
                );
                self.living.residents[idx] = r;
                return;
            }
            if !at_home {
                r.state = "SHELTER".to_string();
                r.mood = "ALARMED".to_string();
                r.target = Some((r.home_x, r.home_y));
                r.target_kind = Some("home".to_string());
                if Self::resident_step_toward(&mut r) {
                    r.sheltered = true;
                    self.resident_milestone(
                        &r,
                        "SHELTERED",
                        &format!("shelters at home from the {}", weather.to_lowercase()),
                    );
                }
                self.living.residents[idx] = r;
                return;
            }
            r.state = "SHELTER".to_string();
            r.target = None;
            r.target_kind = None;
            self.living.residents[idx] = r;
            return;
        }
        if r.sheltered {
            r.sheltered = false;
            r.state = "IDLE".to_string();
            r.target = None;
            r.target_kind = None;
        }
        if r.state == "SHELTER" {
            r.state = "IDLE".to_string();
        }
        // The ANOMALY takes storms as a show (mood only — the client's
        // moodTicks decay has no headless equivalent).
        if shelter_weather && !CAST_SHELTERS[a] {
            r.mood = "DELIGHTED".to_string();
        }

        // 2) INVESTIGATE — freshly built slots near the resident (forward-only).
        if r.state != "INVESTIGATE" && !new_constructs.is_empty() {
            let radius = CAST_INVESTIGATE_RADIUS[a];
            let mut best: Option<(usize, i32)> = None;
            for (ci, (id, sx, sy)) in new_constructs.iter().enumerate() {
                if r.investigated.iter().any(|v| v == id) {
                    continue;
                }
                let cx = sx * SLOT_CELLS + SLOT_CELLS / 2;
                let cy = sy * SLOT_CELLS + SLOT_CELLS / 2;
                let dist = (cx - r.x).abs().max((cy - r.y).abs());
                if dist > radius {
                    continue;
                }
                if best.map(|(_, d)| dist < d).unwrap_or(true) {
                    best = Some((ci, dist));
                }
            }
            if let Some((ci, _)) = best {
                let (id, sx, sy) = &new_constructs[ci];
                r.state = "INVESTIGATE".to_string();
                r.mood = "CURIOUS".to_string();
                r.target = Some((sx * SLOT_CELLS + SLOT_CELLS / 2, sy * SLOT_CELLS + SLOT_CELLS / 2));
                r.target_kind = Some("construct".to_string());
                r.target_entry_id = Some(id.clone());
            }
        }
        if r.state == "INVESTIGATE" {
            if Self::resident_step_toward(&mut r) {
                let (tx, ty) = r.target.unwrap_or((r.x, r.y));
                r.mood = "DELIGHTED".to_string();
                self.resident_milestone(
                    &r,
                    "INVESTIGATED",
                    &format!("investigates the freshly built structure at ({tx},{ty})"),
                );
                if let Some(id) = r.target_entry_id.clone() {
                    r.investigated.push(id);
                    while r.investigated.len() > INVESTIGATED_CAP {
                        r.investigated.remove(0);
                    }
                }
                r.target = None;
                r.target_kind = None;
                r.target_entry_id = None;
                r.state = "IDLE".to_string();
            }
            self.living.residents[idx] = r;
            return;
        }

        // 3) VISIT — monuments are the pilgrimage landmarks (server
        //    stand-in for the client's landmark footprints).
        if r.state != "VISIT"
            && (tick + (r.id as i64) * 7) % VISIT_CHECK_EVERY == 0
            && tick - r.last_visit_tick >= VISIT_COOLDOWN_TICKS
        {
            if let Some(m) = self.nearest_monument(r.x, r.y, CAST_VISIT_RADIUS[a]) {
                r.state = "VISIT".to_string();
                r.mood = "CURIOUS".to_string();
                r.target = Some(m);
                r.target_kind = Some("landmark".to_string());
            }
        }
        if r.state == "VISIT" {
            if Self::resident_step_toward(&mut r) {
                r.visited += 1;
                r.last_visit_tick = tick;
                r.mood = "DELIGHTED".to_string();
                self.resident_milestone(&r, "VISITED", "makes the pilgrimage to the monument");
                r.target = None;
                r.target_kind = None;
                r.state = "IDLE".to_string();
            }
            self.living.residents[idx] = r;
            return;
        }

        // 4) IDLE / WANDER.
        if at_home {
            r.state = "IDLE".to_string();
            r.target = None;
            r.target_kind = None;
            if self.living.rng.next_f64() < 0.35 {
                self.living.residents[idx] = r;
                return;
            }
        }
        r.state = "WANDER".to_string();
        let home_dist = (r.x - r.home_x).abs().max((r.y - r.home_y).abs());
        if home_dist > HOME_RADIUS {
            r.target = Some((r.home_x, r.home_y));
            r.target_kind = Some("home".to_string());
            if Self::resident_step_toward(&mut r) {
                r.target = None;
                r.target_kind = None;
                r.state = "IDLE".to_string();
            }
        } else {
            r.target = None;
            r.target_kind = None;
            // Wander: keep heading 65% of the time, turn otherwise (client
            // 0.35/0.175 split).
            let roll = self.living.rng.next_f64();
            if roll < 0.35 {
                r.dir_idx = (r.dir_idx + if roll < 0.175 { 1 } else { 3 }) % 4;
            }
            let (dx, dy) = DIRS[r.dir_idx as usize];
            r.x += dx;
            r.y += dy;
        }
        self.living.residents[idx] = r;
    }

    /// Wire ledger entry — the client's normalizeStoredMutation shape
    /// (`{v, id, kind, sx, sy, t, seed, data, seq}`).
    fn ledger_entry_wire(&self, e: &LedgerEntry) -> serde_json::Value {
        let data = match e.kind.as_str() {
            "CONSTRUCT" => match &e.bp {
                Some(bp) => json!({ "bp": bp }),
                None => json!({}),
            },
            "DAMAGE" => json!({ "amount": e.amount }),
            "COAT" => json!({ "surface": e.surface, "depth": e.depth }),
            _ => json!({}),
        };
        json!({
            "v": 1,
            "id": e.id,
            "kind": e.kind,
            "sx": e.sx,
            "sy": e.sy,
            "t": e.t,
            "seed": self.seed,
            "seq": e.seq,
            "data": data,
        })
    }

    /// Wire feed row — the client chronicle-event shape for makeEvent.
    fn feed_row_wire(&self, r: &FeedRow) -> serde_json::Value {
        let data = match r.kind.as_str() {
            "WORLD_BUILD" | "WORLD_MATURE" => json!({
                "bp": r.bp.clone().unwrap_or_default(),
                "district": r.district.clone().unwrap_or_default(),
            }),
            "WORLD_REPAIR" => json!({ "district": r.district.clone().unwrap_or_default() }),
            "WORLD_FRONT" => json!({ "weather": r.weather.clone().unwrap_or_default() }),
            "RESIDENT_MILESTONE" => json!({
                "resident": r.resident.clone().unwrap_or_default(),
                "archetype": r.archetype.clone().unwrap_or_default(),
                "milestone": r.milestone.clone().unwrap_or_default(),
                "detail": r.detail.clone().unwrap_or_default(),
            }),
            // worm#112 NPC World Journal: the entry text rides `detail`
            // server-side and is re-wired as `text` for the client feed.
            "WORLD_JOURNAL" => json!({
                "resident": r.resident.clone().unwrap_or_default(),
                "archetype": r.archetype.clone().unwrap_or_default(),
                "text": r.detail.clone().unwrap_or_default(),
                "source": r.source.clone().unwrap_or_default(),
            }),
            _ => json!({}),
        };
        json!({
            "id": r.id,
            "kind": r.kind,
            "x": r.x,
            "y": r.y,
            "t": r.wall_ms,
            "seed": self.seed,
            "data": data,
        })
    }

    fn residents_wire(&self) -> Vec<serde_json::Value> {
        self.living
            .residents
            .iter()
            .map(|r| json!({
                "id": r.id,
                "name": r.name,
                "archetype": r.archetype,
                "state": r.state,
                "mood": r.mood,
                "pos": [r.x, r.y],
                "home": [r.home_x, r.home_y],
                "visited": r.visited,
                "sheltered": r.sheltered,
            }))
            .collect()
    }

    fn director_wire(&self) -> serde_json::Value {
        let d = &self.living.director;
        json!({
            "clock": d.clock,
            "next_at": d.next_at,
            "count": d.count,
            "skipped": d.skipped,
            "active_front": d.front.as_ref().map(|f| json!({
                "weather": f.weather,
                "baseline": f.baseline,
                "starts_at": f.starts_at,
                "ends_at": f.ends_at,
            })),
            // worm#202: calm-window bookkeeping — director ticks until the
            // next scheduled front is allowed (0 = ready now).
            "front_cooldown_ticks": self.living.front_cooldown_until.saturating_sub(d.clock),
            "history": d.history.iter().map(|p| json!({
                "lane": p.lane,
                "t": p.t,
                "sx": p.sx,
                "sy": p.sy,
                "bp": p.bp,
                "weather": p.weather,
                "district": p.district,
            })).collect::<Vec<_>>(),
            "caps": {
                "built": MAX_DISTRICT_BUILT,
                "damaged": MAX_DISTRICT_DAMAGED,
                "coated": MAX_DISTRICT_COATED,
            },
        })
    }

    /// Bounded landmark block for `living.landmark` (worm#174): O(1) wire
    /// shape — revision, last change, scar, phase progress and the derived
    /// crew beat — with the stage/repair targets resolved from the theme's
    /// profile so a reader never needs the pacing config. `null` for themes
    /// without an activated profile (the issue contract: absent on
    /// unrelated themes).
    fn landmark_wire(&self) -> serde_json::Value {
        let Some(lm) = &self.living.landmark else {
            return serde_json::Value::Null;
        };
        let profile = landmark::landmark_profile_for(&self.theme);
        let stage = profile.as_ref().and_then(|p| p.stages.get(lm.stage));
        // worm#177: consolidated "current impact" view — the affected bay,
        // the weather driving it (reason), the phase and the repair seam —
        // so I3/I4 read the weather→work outcome from one place. The bay is
        // the repaired bay while repairing, else the active stage's home bay;
        // the seam is the durable brace left by the last completed repair.
        let affected_bay = lm
            .repair
            .as_ref()
            .map(|r| r.bay.clone())
            .unwrap_or_else(|| {
                profile
                    .as_ref()
                    .map(|p| p.bay_of_stage(lm.stage).to_string())
                    .unwrap_or_default()
            });
        let affected_reason: Option<landmark::FrontWeather> = lm
            .repair
            .as_ref()
            .map(|r| r.weather)
            .or_else(|| lm.prep.as_ref().map(|p| p.weather));
        let affected_seam = lm.last_scar.as_ref().map(|s| s.seam.clone());
        json!({
            "version": lm.version,
            "profile": lm.profile,
            "site_id": lm.site.site_id,
            "phase": lm.phase,
            "cycle": lm.cycle,
            "stage": {
                "index": lm.stage,
                "name": stage.map(|s| s.name).unwrap_or("?"),
                "work": lm.stage_work,
                "target": stage.map(|s| s.target_work).unwrap_or(0),
            },
            "pieces": lm.pieces,
            "revision": lm.revision,
            "hold": {
                "elapsed_ms": lm.hold_elapsed_ms,
                "duration_ms": profile.as_ref().map(|p| p.hold_ms).unwrap_or(0),
            },
            "repair": lm.repair.as_ref().map(|r| json!({
                "work": r.work,
                "target": profile.as_ref().map(|p| p.repair_work).unwrap_or(0),
                "weather": r.weather,
                "bay": r.bay,
            })),
            // worm#177: bounded prep step in flight (thaw/clean; worm#184:
            // GARDEN load) — routine overhead charged before stage work
            // resumes; null when none. The kind is profile-owned: the state
            // carries the weather, the activated profile decides the step.
            "prep": lm.prep.as_ref().map(|p| json!({
                "weather": p.weather,
                "kind": profile.as_ref().and_then(|pr| pr.prep_for(p.weather)),
                "ms_done": p.ms_done,
                "target_ms": profile.as_ref().map(|p| p.prep_target_ms()).unwrap_or(0),
            })),
            "last_scar": lm.last_scar.as_ref().map(|s| json!({
                "id": s.id,
                "weather": s.weather,
                "cycle": s.cycle,
                "revision": s.revision,
                "bay": s.bay,
                "seam": s.seam,
            })),
            // worm#184 (J3) GARDEN: the durable festival mark on a ready
            // lantern dedication (PETALS observed while the dedication was
            // under work). Additive; always false for CYBER. J4/J5 read it
            // to hang the marked lanterns.
            "dedication_marked": lm.dedication_marked,
            // worm#187 (K2) VOLCANO: the one previous cooled shelf retained
            // on wrap — the ending cycle's channel (tongue), now basalt.
            // Additive; always null for CYBER/GARDEN and until the first
            // wrap. K3 (worm#189) reads it with `renewed_module` (the
            // current channel) to reconstruct the island's land story from
            // the snapshot alone.
            "last_shelf": lm.last_shelf.as_ref().map(|sh| json!({
                "id": sh.id,
                "channel": sh.channel,
                "cycle": sh.cycle,
                "revision": sh.revision,
            })),
            // worm#177: the affected bay / reason / phase / repair seam.
            "affected": {
                "bay": affected_bay,
                "reason": affected_reason,
                "phase": lm.phase,
                "seam": affected_seam,
            },
            // worm#177: the named-bay vocabulary (fixed skyline envelope) and
            // the module renewed this cycle — stable keys for I3/I4.
            "bays": profile.as_ref().map(|p| json!(p.bays)).unwrap_or_else(|| json!([])),
            "renewed_module": profile
                .as_ref()
                .map(|p| landmark::renewed_module(p, lm.cycle))
                .unwrap_or(""),
            "last_change": lm.last_change.as_ref().map(|c| json!({
                "id": c.id,
                "kind": c.kind,
                "cycle": c.cycle,
                "revision": c.revision,
            })),
            // worm#176: who changed the project and what they actually did —
            // the tiny bounded recent-outcomes ring (latest ≤ OUTCOME_RING,
            // oldest first), each outcome carrying the theme-facing action
            // key, the actual server resident identity and the transition's
            // stable change id. Empty before the first recorded transition.
            "recent_outcomes": lm.recent_outcomes.iter().map(|o| json!({
                "id": o.id,
                "action": o.action,
                "detail": o.detail,
                "resident_id": o.resident_id,
                "resident_name": o.resident_name,
                "archetype": o.archetype,
                "change_id": o.change_id,
                "cycle": o.cycle,
                "revision": o.revision,
                "at_ms": o.at_ms,
                "delay_ms": o.delay_ms,
            })).collect::<Vec<_>>(),
            // Visual crew-activity beat (H1 contract): derived from processed
            // elapsed only — never gates work.
            "crew_beat": profile
                .as_ref()
                .map(|p| landmark::crew_activity_index(lm, p))
                .unwrap_or(0),
        })
    }

    /// Full Living World hydration block (GET /api/world/:theme) — everything
    /// ui/src/server-world.js needs to rehydrate ledger + feed + director +
    /// residents client-side.
    fn living_wire(&self) -> serde_json::Value {
        json!({
            "ledger": {
                "total": self.living.ledger.len(),
                "capacity": LEDGER_CAP,
                "entries": self.living.ledger.iter().map(|e| self.ledger_entry_wire(e)).collect::<Vec<_>>(),
            },
            "feed": self.living.feed.iter().map(|r| self.feed_row_wire(r)).collect::<Vec<_>>(),
            "director": self.director_wire(),
            "residents": self.residents_wire(),
            // worm#112: the cached journal ring (debug + client display);
            // the live entry also rides the feed as a WORLD_JOURNAL row.
            "journal": {
                "last_day": self.living.journal.last_day,
                "cooldown_ms": world_journal::JOURNAL_COOLDOWN_MS,
                "entries": self.living.journal.entries.iter().map(|e| json!({
                    "day": e.day,
                    "wall_ms": e.wall_ms,
                    "author": e.author,
                    "archetype": e.archetype,
                    "text": e.text,
                    "source": e.source,
                })).collect::<Vec<_>>(),
            },
            // worm#174: the bounded landmark project (null on unrelated themes).
            "landmark": self.landmark_wire(),
        })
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
            // Living World hydration block (worm#111): ledger + feed +
            // director + residents for ui/src/server-world.js.
            "living": self.living_wire(),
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
            // Compact Living World spectator block (worm#111): feed rows
            // newer than `since` + resident/director summaries.
            "living": json!({
                "feed": self.living.feed.iter()
                    .filter(|r| r.tick > since)
                    .map(|r| self.feed_row_wire(r))
                    .collect::<Vec<_>>(),
                "residents": self.residents_wire(),
                "director": json!({
                    "clock": self.living.director.clock,
                    "count": self.living.director.count,
                    "active_front": self.living.director.front.as_ref().map(|f| json!({
                        "weather": f.weather,
                        "starts_at": f.starts_at,
                        "ends_at": f.ends_at,
                    })),
                }),
                "ledger_total": self.living.ledger.len(),
            }),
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
        // Living feed rows carry wall-clock stamps (display metadata — same
        // class as the top-level wall anchor): compare kind/geometry/payload,
        // not stamps.
        for v in [&mut va, &mut vb] {
            if let Some(rows) = v["living"]["feed"].as_array_mut() {
                for row in rows {
                    row.as_object_mut().unwrap().remove("wall_ms");
                }
            }
        }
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

    // ---- Living World bridge (worm#111) -----------------------------------

    /// AC1: the server evolves and persists the Living World — a long run
    /// grows the ledger/director/resident lanes and stays inside every
    /// bounded cap (the same caps the client stores enforce).
    #[test]
    fn living_world_advances_bounds_and_persists() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=4000u64 {
            w.advance_to(t * TICK_MS);
        }
        assert_eq!(w.tick, 4000);
        // Director fired and constructed over the run.
        assert!(w.living.director.count >= 1, "director never fired");
        assert!(!w.living.ledger.is_empty(), "ledger stayed empty");
        // Cast: 4 residents incl. the universal ANOMALY.
        assert_eq!(w.living.residents.len(), 4);
        assert!(w.living.residents.iter().any(|r| r.archetype == "ANOMALY"));
        // Feed carries Living World rows (arrivals at minimum).
        assert!(!w.living.feed.is_empty());
        assert!(w.living.feed.iter().any(|r| r.kind == "RESIDENT_MILESTONE"));
        // Bounded caps.
        assert!(w.living.ledger.len() <= LEDGER_CAP);
        assert!(w.living.feed.len() <= LIVING_FEED_CAP);
        assert!(w.living.director.history.len() <= DIRECTOR_HISTORY_CAP);
        // Vocabulary: every entry is a client-recognized mutation kind.
        for e in &w.living.ledger {
            assert!(matches!(
                e.kind.as_str(),
                "CONSTRUCT" | "DAMAGE" | "COLLAPSE" | "REPAIR" | "COAT"
            ));
        }
        // Marks stay consistent with the log fold (built ⇒ present).
        for (key, m) in &w.living.marks {
            assert!(m.built || m.coat.is_some(), "dangling mark {key}");
        }
    }

    /// AC1 (restart half): the Living World survives a checkpoint round-trip
    /// byte-identically, and lazy catch-up keeps evolving it after reload.
    #[test]
    fn living_state_survives_checkpoint_restart() {
        let mut a = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=2500u64 {
            a.advance_to(t * TICK_MS);
        }
        let cp = a.to_checkpoint().unwrap();
        let b = World::from_checkpoint(&cp).unwrap();
        // Clean reload: Living World state identical.
        assert_eq!(
            serde_json::to_value(&b.living).unwrap(),
            serde_json::to_value(&a.living).unwrap()
        );
        // Recovered with downtime: keeps evolving, still bounded.
        let mut c = World::from_checkpoint(&cp).unwrap();
        c.recover(60_000, a.wall_ms + 60_000);
        assert!(c.living.director.clock > b.living.director.clock);
        assert!(c.living.ledger.len() <= LEDGER_CAP);
        assert!(c.living.feed.len() <= LIVING_FEED_CAP);
    }

    /// Same seed ⇒ identical Living World evolution (the client hydrates by
    /// id-dedup, but determinism keeps same-seed worlds converged).
    #[test]
    fn living_checkpoint_is_deterministic() {
        let mut a = World::new("GARDEN", 99, 0, 500);
        let mut b = World::new("GARDEN", 99, 0, 500);
        for t in 1..=1500u64 {
            a.advance_to(t * TICK_MS);
            b.advance_to(t * TICK_MS);
        }
        assert_eq!(
            serde_json::to_value(&a.living).unwrap(),
            serde_json::to_value(&b.living).unwrap()
        );
    }

    /// Distinct (sx, sy) slots carrying a DAMAGE write in the ledger.
    fn damaged_slot_set(w: &World) -> std::collections::BTreeSet<(i32, i32)> {
        let mut set = std::collections::BTreeSet::new();
        for e in &w.living.ledger {
            if e.kind == "DAMAGE" {
                set.insert((e.sx, e.sy));
            }
        }
        set
    }

    /// worm#202: a peak front's onset burst chips a bounded cluster of
    /// undamaged built slots — distinct slots only, damaged slots wait for
    /// the REPAIR lane, and an exhausted cluster chips nothing.
    #[test]
    fn peak_impact_burst_chips_distinct_undamaged_slots() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        let focus = w.living_focus();
        let fsx = focus.0.div_euclid(SLOT_CELLS);
        let fsy = focus.1.div_euclid(SLOT_CELLS);
        // A 7-slot cluster inside the ±DIRECTOR_RADIUS_SLOTS burst window.
        let cluster = [(-1, -1), (0, -1), (1, -1), (-1, 0), (0, 0), (1, 0), (0, 1)];
        for &(dx, dy) in &cluster {
            w.living_append("CONSTRUCT", fsx + dx, fsy + dy, None, 0, None, 0.0);
        }
        let built: u32 = w.scan_districts().values().map(|d| d.0).sum();
        assert_eq!(built as usize, cluster.len(), "fresh world starts with only our cluster");
        w.peak_impact_burst(focus, PEAK_IMPACT_HURRICANE);
        let first = damaged_slot_set(&w);
        assert_eq!(first.len(), PEAK_IMPACT_HURRICANE, "the first burst chips the budget");
        // A second burst skips the damaged slots and chips fresh ones.
        w.peak_impact_burst(focus, PEAK_IMPACT_HURRICANE);
        let second = damaged_slot_set(&w);
        assert_eq!(second.len(), cluster.len(), "the second burst chips the remaining slots");
        // Exhausted cluster: no further chips (damaged slots are REPAIR's job).
        w.peak_impact_burst(focus, PEAK_IMPACT_HURRICANE);
        assert_eq!(damaged_slot_set(&w).len(), cluster.len(), "an exhausted cluster chips nothing");
        // Every chip is mark-consistent.
        for (sx, sy) in damaged_slot_set(&w) {
            let m = w.living.marks.get(&format!("{},{}", sx, sy)).expect("chipped slot has a mark");
            assert!(m.built && m.damaged, "chipped slot is a damaged structure");
        }
    }

    /// worm#202: the calm window withholds scheduled fronts; front expiry
    /// arms the drawn window before the proposal work of that tick.
    #[test]
    fn front_cooldown_gates_scheduled_fronts() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        let focus = w.living_focus();
        // At rest, with no window and no active front, the pool is open.
        let scan = w.scan_districts();
        assert!(!w.front_candidates(focus, &scan).is_empty(), "fronts available at rest");
        // Inside the window the pool is withheld.
        w.living.front_cooldown_until = w.living.director.clock + 500;
        let scan = w.scan_districts();
        assert!(w.front_candidates(focus, &scan).is_empty(), "the calm window withholds fronts");
        // Past the window the pool reopens.
        w.living.director.clock += 500;
        let scan = w.scan_districts();
        assert!(!w.front_candidates(focus, &scan).is_empty(), "fronts resume after the window");
        // An active front withholds the pool (the one-front-at-a-time contract).
        w.living.director.front = Some(Front {
            weather: "RAIN".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 10,
        });
        let scan = w.scan_districts();
        assert!(w.front_candidates(focus, &scan).is_empty(), "an active front withholds the pool");
        // Expiry arms the drawn window before proposal work runs.
        w.living.director.clock = 100;
        w.living.director.front = Some(Front {
            weather: "RAIN".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 101,
        });
        w.living.director.next_at = u64::MAX; // keep this tick proposal-free
        w.step_living_director(); // clock → 101 = ends_at ⇒ expiry
        assert!(w.living.director.front.is_none(), "the front expired");
        assert!(
            w.living.front_cooldown_until >= 101 + FRONT_COOLDOWN_MIN_TICKS
                && w.living.front_cooldown_until <= 101 + FRONT_COOLDOWN_MAX_TICKS,
            "expiry armed a drawn calm window (got {})",
            w.living.front_cooldown_until
        );
    }

    /// worm#202: over a long run, fronts stay spaced — every expiry arms a
    /// drawn window, and every successor front starts after it elapses.
    #[test]
    fn front_pacing_respects_the_calm_window_over_a_long_run() {
        let mut w = World::new("CYBER", 4242, 0, 1_000);
        let mut active = false;
        let mut starts: Vec<u64> = Vec::new();
        let mut windows: Vec<(u64, u64)> = Vec::new(); // (ends_at, cooldown_until)
        for t in 1..=60_000u64 {
            w.advance_to(t * TICK_MS);
            let front = w.living.director.front.clone();
            let now = front.is_some();
            if now && !active {
                starts.push(front.unwrap().starts_at);
            }
            if !now && active {
                // Expired this tick: the window was armed in the same step.
                windows.push((w.living.director.clock, w.living.front_cooldown_until));
            }
            active = now;
        }
        assert!(!starts.is_empty(), "a front fires over the run");
        for (ends, until) in &windows {
            assert!(
                *until >= *ends + FRONT_COOLDOWN_MIN_TICKS
                    && *until <= *ends + FRONT_COOLDOWN_MAX_TICKS,
                "expiry armed a drawn calm window (front ended {ends}, window until {until})"
            );
        }
        // Every successor front starts after the previous calm window.
        for (i, s) in starts.iter().enumerate().skip(1) {
            let (ends, until) = windows[i - 1];
            assert!(
                *s >= until,
                "front {i} started inside the calm window (start {s}, window {ends}→{until})"
            );
        }
    }

    /// AC3: pre-#111 checkpoints (version 1, no `living` field) reset
    /// gracefully — `from_checkpoint` rejects them so the route recreates a
    /// fresh world instead of panicking.
    #[test]
    fn old_version_checkpoint_resets_gracefully() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=500u64 {
            w.advance_to(t * TICK_MS);
        }
        let base: serde_json::Value = serde_json::from_str(&w.to_checkpoint().unwrap()).unwrap();
        // Stale version on an otherwise-current blob ⇒ version gate rejects.
        let mut stale = base.clone();
        stale["v"] = serde_json::json!(1);
        assert!(World::from_checkpoint(&stale.to_string()).is_err());
        // The real pre-#111 shape: no `living` field ⇒ schema rejects.
        let mut no_living = base;
        no_living.as_object_mut().unwrap().remove("living");
        assert!(World::from_checkpoint(&no_living.to_string()).is_err());
    }

    /// AC2 (server half): `GET /api/world/:theme` and the stream expose the
    /// Living World in the client's wire vocabulary.
    #[test]
    fn snapshot_and_stream_expose_living() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=800u64 {
            w.advance_to(t * TICK_MS);
        }
        let snap = w.snapshot(0, "ok");
        let living = &snap["living"];
        // Ledger wire entries carry the client normalizeStoredMutation shape.
        let entries = living["ledger"]["entries"].as_array().unwrap();
        assert!(!entries.is_empty());
        let e = &entries[0];
        assert_eq!(e["v"], serde_json::json!(1));
        assert!(e["id"].as_str().unwrap().starts_with("sw-CYBER-"));
        assert!(e["kind"].is_string());
        assert!(e["sx"].is_number() && e["sy"].is_number());
        assert!(e["data"].is_object());
        assert_eq!(living["ledger"]["total"], serde_json::json!(w.living.ledger.len()));
        // Feed + director + residents summaries.
        assert!(living["feed"].as_array().unwrap().iter().any(|r| r["kind"]
            .as_str()
            .map(|k| k.starts_with("WORLD_") || k == "RESIDENT_MILESTONE")
            .unwrap_or(false)));
        assert_eq!(living["director"]["clock"], serde_json::json!(w.living.director.clock));
        assert_eq!(living["residents"].as_array().unwrap().len(), 4);
        // Stream: compact living block (feed rows newer than `since`).
        let stream = w.stream_view(0, 0, 0, "ok");
        assert!(stream["living"]["feed"].as_array().is_some());
        assert_eq!(stream["living"]["residents"].as_array().unwrap().len(), 4);
        assert_eq!(stream["living"]["ledger_total"], serde_json::json!(w.living.ledger.len()));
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

    // ---- NPC World Journal (worm#112) --------------------------------------

    /// AC1/AC2 (server half): the plan gates on material + world day, the
    /// committed entry rides the feed + snapshot, and the ring is bounded.
    #[test]
    fn journal_plan_gates_on_material_and_world_day() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        let day = 20_000u64;
        let now = world_journal::WORLD_DAY_MS * day + 5_000;
        // Fresh world: no mutations yet ⇒ nothing to summarize.
        assert!(w.journal_plan(now).is_none());
        for t in 1..=4_000u64 {
            w.advance_to(t * TICK_MS);
        }
        assert!(!w.living.ledger.is_empty());
        let (plan_day, facts) = w.journal_plan(now).expect("due once material exists");
        assert_eq!(plan_day, day);
        assert_eq!(
            facts.author_name,
            w.living.residents[world_journal::author_index(day, w.living.residents.len())].name
        );
        assert!(!facts.events.is_empty(), "facts carry the ledger");
        // Commit, then the same day is done and the next day is due again.
        let text = world_journal::template_entry(&facts);
        w.push_journal_entry(world_journal::JournalEntry {
            day: plan_day,
            wall_ms: now,
            author: facts.author_name.clone(),
            archetype: facts.author_archetype.clone(),
            text,
            source: "template".to_string(),
        });
        assert!(w.journal_plan(now).is_none(), "same day: already written");
        assert!(w.journal_plan(world_journal::WORLD_DAY_MS * (day + 1)).is_some(), "next day: due");
    }

    #[test]
    fn journal_entry_rides_feed_snapshot_and_checkpoint() {
        let mut w = World::new("GARDEN", 99, 0, 1_000);
        for t in 1..=2_000u64 {
            w.advance_to(t * TICK_MS);
        }
        let (day, facts) = w.journal_plan(world_journal::WORLD_DAY_MS * 20_001 + 7).unwrap();
        let text = world_journal::template_entry(&facts);
        w.push_journal_entry(world_journal::JournalEntry {
            day,
            wall_ms: world_journal::WORLD_DAY_MS * 20_001 + 7,
            author: facts.author_name.clone(),
            archetype: facts.author_archetype.clone(),
            text: text.clone(),
            source: "template".to_string(),
        });
        // Feed row: author name/archetype + the entry text.
        let row = w.living.feed.iter().rev().find(|r| r.kind == "WORLD_JOURNAL").expect("journal feed row");
        assert_eq!(row.resident.as_deref(), Some(facts.author_name.as_str()));
        assert_eq!(row.archetype.as_deref(), Some(facts.author_archetype.as_str()));
        assert_eq!(row.detail.as_deref(), Some(text.as_str()));
        // Snapshot: living.journal ring + the wire row carries `text`.
        let snap = w.snapshot(0, "ok");
        let entries = snap["living"]["journal"]["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["text"].as_str(), Some(text.as_str()));
        assert_eq!(entries[0]["source"].as_str(), Some("template"));
        assert_eq!(snap["living"]["journal"]["last_day"], serde_json::json!(day));
        let wire_row = snap["living"]["feed"].as_array().unwrap().iter()
            .find(|r| r["kind"] == "WORLD_JOURNAL").expect("wire row");
        assert_eq!(wire_row["data"]["text"].as_str(), Some(text.as_str()));
        assert_eq!(wire_row["data"]["resident"].as_str(), Some(facts.author_name.as_str()));
        // Checkpoint round-trip keeps the journal cache.
        let cp = w.to_checkpoint().unwrap();
        let b = World::from_checkpoint(&cp).unwrap();
        assert_eq!(b.living.journal.entries.len(), 1);
        assert_eq!(b.living.journal.last_day, day);
        assert_eq!(b.living.journal.entries[0].text, text);
    }

    #[test]
    fn journal_ring_is_bounded_and_never_regresses() {
        let mut w = World::new("CYBER", 7, 0, 1_000);
        for t in 1..=500u64 {
            w.advance_to(t * TICK_MS);
        }
        let (_, facts) = w.journal_plan(world_journal::WORLD_DAY_MS * 20_000).unwrap();
        for i in 0..(world_journal::JOURNAL_CAP + 3) {
            let day = 20_000 + i as u64;
            w.push_journal_entry(world_journal::JournalEntry {
                day,
                wall_ms: world_journal::WORLD_DAY_MS * day,
                author: facts.author_name.clone(),
                archetype: facts.author_archetype.clone(),
                text: format!("entry {i}"),
                source: "template".to_string(),
            });
        }
        assert_eq!(w.living.journal.entries.len(), world_journal::JOURNAL_CAP);
        assert_eq!(w.living.journal.entries.last().unwrap().text, format!("entry {}", world_journal::JOURNAL_CAP + 2));
        assert_eq!(w.living.journal.last_day, 20_000 + world_journal::JOURNAL_CAP as u64 + 2);
        // A stale (already-written) day is a no-op — the cache never regresses.
        let before = w.living.journal.clone();
        w.push_journal_entry(world_journal::JournalEntry {
            day: 20_001,
            wall_ms: 0,
            author: facts.author_name.clone(),
            archetype: facts.author_archetype.clone(),
            text: "stale".to_string(),
            source: "template".to_string(),
        });
        assert_eq!(w.living.journal.last_day, before.last_day);
        assert_eq!(w.living.journal.entries.len(), world_journal::JOURNAL_CAP);
    }

    /// worm#112 adds LivingWorld.journal as an additive serde(default) field:
    /// no CHECKPOINT_VERSION bump — live v2 blobs keep parsing (and old
    /// binaries ignore the new field: no deny_unknown_fields anywhere).
    #[test]
    fn pre_112_v2_checkpoint_without_journal_parses() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=500u64 {
            w.advance_to(t * TICK_MS);
        }
        let mut blob: serde_json::Value = serde_json::from_str(&w.to_checkpoint().unwrap()).unwrap();
        blob["living"].as_object_mut().unwrap().remove("journal");
        let parsed = World::from_checkpoint(&blob.to_string()).expect("pre-#112 v2 blob parses");
        assert_eq!(parsed.living.journal.entries.len(), 0);
        assert_eq!(parsed.living.journal.last_day, 0);
    }

    // -- worm#174: landmark checkpoint + snapshot wiring ------------------------

    /// A pre-#174 v2 blob (no `landmark` key) parses with cast, ledger,
    /// journal and director intact; the landmark block is absent (None) and
    /// genesis-fresh at the first observed tick — elapsed starts from zero,
    /// never backdated by the world's age before the feature existed.
    #[test]
    fn pre_feature_v2_blob_parses_and_landmark_genesis_fresh() {
        // Part A — a mature blob keeps everything except the new block.
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=2_500u64 {
            w.advance_to(t * TICK_MS);
        }
        let (day, facts) = w.journal_plan(world_journal::WORLD_DAY_MS * 20_001 + 7).unwrap();
        w.push_journal_entry(world_journal::JournalEntry {
            day,
            wall_ms: world_journal::WORLD_DAY_MS * 20_001 + 7,
            author: facts.author_name.clone(),
            archetype: facts.author_archetype.clone(),
            text: world_journal::template_entry(&facts),
            source: "template".to_string(),
        });
        let mut blob: serde_json::Value =
            serde_json::from_str(&w.to_checkpoint().unwrap()).unwrap();
        let had_landmark = blob["living"].as_object().unwrap().contains_key("landmark");
        blob["living"].as_object_mut().unwrap().remove("landmark");
        let parsed = World::from_checkpoint(&blob.to_string()).expect("pre-#174 v2 blob parses");
        assert!(had_landmark, "the fixture blob must carry the block we remove");
        assert!(parsed.living.landmark.is_none());
        // Cast, ledger, journal, director: untouched by the missing block.
        assert_eq!(parsed.living.residents.len(), 4);
        assert!(!parsed.living.ledger.is_empty());
        assert_eq!(parsed.living.journal.entries.len(), 1);
        assert_eq!(parsed.living.journal.last_day, day);
        assert_eq!(parsed.living.director.clock, w.living.director.clock);

        // Part B — lazy genesis at a young world: 20 ticks old (1_040 ms),
        // then 5 observed ticks. Correct elapsed-from-zero gives
        // floor(5*52*4/250) = 4 work units (worm#274's sparse band delivers
        // 4× while the site is sparse); a backdated genesis would charge
        // floor(25*52*4/250) = 20 — the discriminator. (No proposal can fire
        // before tick 70, so no front interferes.)
        let mut young = World::new("CYBER", 7, 0, 0);
        for t in 1..=20u64 {
            young.advance_to(t * TICK_MS);
        }
        let mut yblob: serde_json::Value =
            serde_json::from_str(&young.to_checkpoint().unwrap()).unwrap();
        yblob["living"].as_object_mut().unwrap().remove("landmark");
        let mut y = World::from_checkpoint(&yblob.to_string()).unwrap();
        assert!(y.living.landmark.is_none());
        for _ in 0..5 {
            y.step();
        }
        let lm = y.living.landmark.as_ref().expect("genesis at first tick");
        assert_eq!(lm.phase, landmark::Phase::Working);
        assert_eq!(lm.stage_work, 4, "elapsed must start at zero (no backdating)");
        assert_eq!(lm.pieces, 0);
        assert_eq!(lm.revision, 0);
        assert!(lm.last_change.is_none());
    }

    /// Landmark state checkpoints and replays deterministically: same seed ⇒
    /// identical evolution, the checkpoint round-trip preserves the block,
    /// and the bounded snapshot wire carries revision / last change / scar /
    /// phase progress.
    #[test]
    fn landmark_checkpoints_roundtrip_and_is_deterministic() {
        let mut a = World::new("CYBER", 1337, 0, 1_000);
        let mut b = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=2_500u64 {
            a.advance_to(t * TICK_MS);
            b.advance_to(t * TICK_MS);
        }
        // Determinism: identical worlds converge (landmark included).
        assert_eq!(a.living.landmark, b.living.landmark);
        let lm = a.living.landmark.as_ref().expect("CYBER activates the landmark");
        assert!(a.landmark_dirty, "stepping marks the landmark dirty");
        // Checkpoint round-trip: the block survives serialization.
        let cp = a.to_checkpoint().unwrap();
        assert!(cp.contains("\"landmark\""));
        let c = World::from_checkpoint(&cp).unwrap();
        assert_eq!(c.living.landmark, a.living.landmark);
        // Bounded snapshot wire: revision + last change + phase progress.
        let wire = a.landmark_wire();
        assert_eq!(wire["version"], serde_json::json!(landmark::LANDMARK_VERSION));
        assert_eq!(wire["profile"], serde_json::json!("CYBER"));
        assert_eq!(wire["site_id"], serde_json::json!(landmark::site_id("CYBER", 1337)));
        assert_eq!(wire["revision"], serde_json::json!(lm.revision));
        assert_eq!(wire["pieces"], serde_json::json!(lm.pieces));
        assert!(wire["phase"].is_string());
        assert!(wire["stage"]["target"].is_number());
        assert!(wire["hold"]["duration_ms"].is_number());
        assert!(wire["crew_beat"].is_number());
        // Optional blocks are null or objects — never unbounded.
        for k in ["repair", "last_scar", "last_change"] {
            assert!(wire[k].is_null() || wire[k].is_object(), "{k}");
        }
        // The snapshot exposes the same block under living.landmark.
        let snap = a.snapshot(0, "ok");
        assert_eq!(snap["living"]["landmark"], wire);
    }

    /// Warm vs cold: a world reloaded from a checkpoint and recovered through
    /// downtime charges the same landmark elapsed as one advanced through the
    /// same ticks on the warm path — passive elapsed is accounted once per
    /// interval on both paths (no double charge, no missed charge).
    #[test]
    fn warm_and_cold_recovery_charge_landmark_identically() {
        let mut a = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=2_500u64 {
            a.advance_to(t * TICK_MS);
        }
        let cp = a.to_checkpoint().unwrap();
        let base_beat = a.landmark_wire()["crew_beat"].as_u64().unwrap();

        // Cold path: reload + recover through 100 ticks of downtime.
        let mut cold = World::from_checkpoint(&cp).unwrap();
        cold.recover(999_999, 1_000 + 100 * TICK_MS);

        // Warm path: reload + advance the same 100 ticks through the lazy
        // tick engine (the loaded monotonic anchor re-bases at 0, so the
        // first advance_to charges exactly the 100-tick delta).
        let mut warm = World::from_checkpoint(&cp).unwrap();
        warm.advance_to(100 * TICK_MS);

        // Full Living World convergence: the landmark hook consumes no RNG
        // and touches no other state, so the rest of the sim is identical.
        assert_eq!(
            serde_json::to_value(&cold.living).unwrap(),
            serde_json::to_value(&warm.living).unwrap()
        );
        let cold_beat = cold.landmark_wire()["crew_beat"].as_u64().unwrap();
        let warm_beat = warm.landmark_wire()["crew_beat"].as_u64().unwrap();
        assert_eq!(cold_beat, warm_beat);
        // anchor 130_000 → beat 8; +100 ticks (5_200 ms) → beat 9. A missed
        // charge gives +0, a double charge gives more — both fail here.
        assert_eq!(cold_beat, base_beat + 1);
    }

    /// Extra viewers add no landmark progress: same-time reads are no-ops,
    /// stream/snapshot interleaving does not disturb the block (the compact
    /// stream view never carries it), and a cold reload of the same
    /// checkpoint converges to the identical state.
    #[test]
    fn extra_viewers_and_same_time_reads_add_no_landmark_progress() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        for t in 1..=500u64 {
            w.advance_to(t * TICK_MS);
        }
        let before = w.living.landmark.clone();
        // Same-time read: zero ticks, zero progress.
        assert_eq!(w.advance_to(500 * TICK_MS), 0);
        assert_eq!(w.living.landmark, before);
        // Interleaved stream + snapshot reads: the block is stable.
        let snap1 = w.snapshot(0, "ok");
        let stream = w.stream_view(0, 0, 0, "ok");
        let snap2 = w.snapshot(0, "ok");
        assert!(stream["living"]["landmark"].is_null());
        assert_eq!(snap1["living"]["landmark"], snap2["living"]["landmark"]);
        assert_eq!(snap1["living"]["landmark"], w.landmark_wire());
        // A second viewer cold-loading the same checkpoint converges.
        let cp = w.to_checkpoint().unwrap();
        let viewer = World::from_checkpoint(&cp).unwrap();
        assert_eq!(viewer.living.landmark, before);
    }

    /// A front wholly between polls: a STORM front injected at clock 0 and
    /// expiring at clock 250 is captured by the single 400-tick catch-up —
    /// the peak overlap opens the bounded repair exactly once (front-id
    /// dedup), and the repair is still in flight at the 360-unit scale.
    #[test]
    fn front_wholly_between_polls_is_captured_once() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        // Inject before any proposal can fire (first delay ≥ 70 ticks) and
        // before the first step observes anything. The director can never
        // replace an active front (front_candidates gates on it), and the
        // post-expiry calm window (≥ 1400 ticks) outlasts the catch-up.
        w.living.director.front = Some(Front {
            weather: "STORM".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 250,
        });
        // One poll interval: 400 ticks of catch-up in a single advance.
        let advanced = w.advance_to(400 * TICK_MS);
        assert_eq!(advanced, 400);
        let lm = w.living.landmark.as_ref().expect("landmark active");
        assert_eq!(lm.phase, landmark::Phase::Repairing);
        let repair = lm.repair.as_ref().expect("peak front opened a repair");
        assert_eq!(repair.weather, landmark::FrontWeather::Storm);
        // 400 ticks = 20_800 ms ⇒ 83 units — charged once, far below the
        // 360-unit completion bound (repair still in flight).
        assert!(repair.work > 0 && repair.work < 360);
        // No irreversible side effects yet.
        assert_eq!(lm.pieces, 0);
        assert_eq!(lm.revision, 0);
        assert!(lm.last_scar.is_none());
        assert!(lm.last_change.is_none());
        assert_eq!(lm.stage_work, 0, "the interval was charged to the repair");
    }

    /// worm#180 (H6) — the server-side half of the departure/return proof:
    /// a departure that outlasts the catch-up cap returns to a world charged
    /// EXACTLY the clamped elapsed (identical to a warm path through the same
    /// ticks), the injected peak front is captured once as the bounded
    /// repair, and a later restart plus a second cold viewer neither
    /// re-charge nor re-record anything. The front is explicit simulated
    /// input (the reducer's documented front path, injected at the director
    /// seam) — this test never claims naturally observed weather.
    #[test]
    fn departure_beyond_the_cap_charges_exactly_and_replays_nothing() {
        // Genesis + a short warm-up so the project has real elapsed history.
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        // No director proposals inside the window: the injected front is the
        // only weather the reducer sees.
        w.living.director.next_at = u64::MAX / 2;
        w.advance_to(100 * TICK_MS);
        let departed = w.living.landmark.clone().expect("landmark active");
        assert_eq!(departed.site.site_id, "cyber:1337");
        assert_eq!(departed.phase, landmark::Phase::Working);
        assert_eq!(departed.stage_work, 83, "100 ticks = 5_200 ms; worm#274 band 4× → 83 units");

        // Injected STORM front spanning the whole return window (a peak
        // front opens the one bounded repair; the front outlives the
        // clamped catch-up, so the window is front-covered end to end).
        w.living.director.front = Some(Front {
            weather: "STORM".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: w.living.director.clock,
            ends_at: w.living.director.clock + 2_000,
        });
        // The route refreshes the wall anchor at every checkpoint save.
        w.wall_ms = 1_000 + 100 * TICK_MS;
        let cp = w.to_checkpoint().unwrap();

        // --- Departure: downtime 3x the cap. Return: clamped, logged. ---
        let downtime = 3 * MAX_CATCHUP_TICKS * TICK_MS;
        let mut ret = World::from_checkpoint(&cp).unwrap();
        let caught = ret.recover(999_999, w.wall_ms + downtime);
        assert_eq!(caught, MAX_CATCHUP_TICKS, "a return beyond the cap clamps");
        assert!(ret.chronicle.iter().any(|e| e.kind == "recovered"));

        // The injected front was captured exactly once: the peak overlap
        // opened the bounded repair and charged it instead of stage work —
        // still in flight (a 360-unit repair cannot finish inside one
        // clamped window). The frozen stage work is never erased.
        let lm = ret.living.landmark.as_ref().expect("landmark active");
        assert_eq!(lm.phase, landmark::Phase::Repairing);
        let repair = lm.repair.as_ref().expect("peak front opened a repair");
        assert_eq!(repair.weather, landmark::FrontWeather::Storm);
        assert!(repair.work > 0 && repair.work < 360, "repair in flight, bounded");
        assert_eq!(lm.stage_work, departed.stage_work, "stage work frozen, never erased");
        // Identity preserved: same site, no regenesis, no irreversible bump.
        assert_eq!(lm.site, departed.site);
        assert_eq!(lm.pieces, departed.pieces);
        assert_eq!(lm.revision, departed.revision);
        assert!(lm.last_change.is_none(), "a repair opening is not a transition");
        assert!(lm.recent_outcomes.is_empty(), "no actor for a front charge");

        // --- Exact charge across the cap: the warm path through the same
        // clamped ticks converges on the identical Living World — no double
        // charge at the clamp boundary, no missed charge, the front observed
        // identically on both paths. ---
        let mut warm = World::from_checkpoint(&cp).unwrap();
        // Mirror the instance that never left: it holds the pre-departure
        // anchor (last_tick_ms is runtime-only, serde-skipped by design) and
        // lazily ticks the same window a cold return charges.
        warm.last_tick_ms = 100 * TICK_MS;
        warm.advance_to(100 * TICK_MS + MAX_CATCHUP_TICKS * TICK_MS);
        assert_eq!(
            serde_json::to_value(&warm.living).unwrap(),
            serde_json::to_value(&ret.living).unwrap(),
            "cold recover and warm advance must charge identically across the cap",
        );

        // --- Restart after the return: checkpoint, cold reload ("new
        // process"), 10 s of downtime (below the cap → full catch-up, but
        // logged as a real restart). The resumed world equals a warm run
        // through the same ticks: the restart neither re-charges elapsed
        // already charged nor re-records anything. ---
        let restart_downtime_ms = 10_000;
        let cp2 = ret.to_checkpoint().unwrap();
        let mut re = World::from_checkpoint(&cp2).unwrap();
        let caught2 = re.recover(888_888, ret.wall_ms + restart_downtime_ms);
        assert_eq!(caught2, restart_downtime_ms / TICK_MS);
        assert!(re.chronicle.iter().any(|e| e.kind == "recovered"));
        let mut warm2 = World::from_checkpoint(&cp2).unwrap();
        // Same mirror: the uninterrupted instance holds the return-point
        // anchor and lazily ticks the restart window.
        warm2.last_tick_ms = 999_999;
        warm2.advance_to(999_999 + (restart_downtime_ms / TICK_MS) * TICK_MS);
        assert_eq!(
            serde_json::to_value(&warm2.living).unwrap(),
            serde_json::to_value(&re.living).unwrap(),
            "a restart must resume exactly where the uninterrupted run is",
        );
        // The repair keeps charging from its persisted work — never
        // re-charged from zero, never stranded.
        let lm2 = re.living.landmark.as_ref().expect("landmark active");
        assert_eq!(lm2.phase, landmark::Phase::Repairing);
        let repair2 = lm2.repair.as_ref().expect("repair still in flight");
        assert!(repair2.work > repair.work, "repair resumed from persisted work");
        assert!(repair2.work < 360);
        assert!(lm2.recent_outcomes.is_empty(), "the restart re-recorded nothing");

        // --- Second viewer: a second cold load of the SAME checkpoint,
        // charged the SAME downtime, converges on the identical state —
        // progress comes from elapsed time, never from reader count. ---
        let mut viewer = World::from_checkpoint(&cp2).unwrap();
        let caught3 = viewer.recover(777_777, ret.wall_ms + restart_downtime_ms);
        assert_eq!(caught3, restart_downtime_ms / TICK_MS);
        assert_eq!(
            serde_json::to_value(&viewer.living).unwrap(),
            serde_json::to_value(&re.living).unwrap(),
            "a second cold viewer converges on the same state",
        );
        let before_reads = re.living.landmark.clone();
        assert_eq!(re.advance_to(re.last_tick_ms), 0, "a same-time read advances nothing");
        assert_eq!(re.living.landmark, before_reads);

        // --- Seed separation: a different seed is a different world. Its
        // site identity differs and it evolves on its OWN elapsed only —
        // nothing in the departure/return/restart window above touches it. ---
        let mut other = World::new("CYBER", 1338, 0, 1_000);
        other.living.director.next_at = u64::MAX / 2;
        other.advance_to(100 * TICK_MS);
        let oth = other.living.landmark.as_ref().expect("landmark active");
        assert_eq!(oth.site.site_id, "cyber:1338");
        assert_ne!(oth.site.site_id, departed.site.site_id);
        assert_eq!(oth.stage_work, 83, "the other seed charged only its own elapsed");
        assert_eq!(oth.revision, 0);
        assert!(oth.recent_outcomes.is_empty());
    }

    /// worm#177 acceptance: snapshot examples for I3/I4. The consolidated
    /// weather→work impact (affected bay / reason / phase / repair seam), the
    /// bounded prep step, the named-bay vocabulary and the renewed module are
    /// all published on the existing `living.landmark` block — I3/I4 read the
    /// weather→work outcome from one place without re-deriving pacing.
    #[test]
    fn landmark_wire_publishes_weather_impact_for_i3_i4() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        // A storm long enough to both open and finish one repair inside the
        // front (the active front also blocks the director from proposing).
        w.living.director.front = Some(Front {
            weather: "STORM".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 2_000,
        });

        // During the repair: the affected bay is the repaired bay, the reason
        // is the driving front, the phase is REPAIRING, and no scar yet.
        w.advance_to(100 * TICK_MS);
        let wire = w.landmark_wire();
        assert_eq!(wire["affected"]["bay"], serde_json::json!("CORE_WEST"));
        assert_eq!(wire["affected"]["reason"], serde_json::json!("STORM"));
        assert_eq!(wire["affected"]["phase"], serde_json::json!("REPAIRING"));
        assert!(wire["affected"]["seam"].is_null(), "no completed repair yet");
        assert_eq!(wire["repair"]["bay"], serde_json::json!("CORE_WEST"));
        assert_eq!(wire["repair"]["weather"], serde_json::json!("STORM"));
        assert!(wire["prep"].is_null(), "a storm opens no thaw/clean step");
        assert!(wire["last_scar"].is_null());
        // The named-bay vocabulary + renewed module are stable I3/I4 keys.
        assert!(wire["bays"].as_array().is_some_and(|b| !b.is_empty()));
        assert_eq!(wire["renewed_module"], serde_json::json!("WEST_WING"));

        // After the repair completes: the durable brace names the bay + seam,
        // and `affected.seam` mirrors it (a later visit recognises the brace).
        // Advance in catch-up-sized chunks — a single 1_700-tick jump would be
        // clamped to MAX_CATCHUP_TICKS and silently drop the elapsed.
        w.advance_to(1_100 * TICK_MS); // ticks 100 → 1_100
        w.advance_to(1_800 * TICK_MS); // ticks 1_100 → 1_800
        let wire = w.landmark_wire();
        assert_eq!(wire["affected"]["phase"], serde_json::json!("WORKING"));
        assert_eq!(wire["last_scar"]["bay"], serde_json::json!("CORE_WEST"));
        assert_eq!(wire["last_scar"]["seam"], serde_json::json!("seam:1:1"));
        assert_eq!(wire["last_scar"]["weather"], serde_json::json!("STORM"));
        assert_eq!(wire["affected"]["seam"], wire["last_scar"]["seam"]);
        // The snapshot exposes the identical block.
        let snap = w.snapshot(0, "ok");
        assert_eq!(snap["living"]["landmark"], wire);

        // The bounded prep step is published the same way: SNOW queues a thaw
        // step charged before stage work resumes.
        let mut ws = World::new("CYBER", 1337, 0, 1_000);
        ws.living.director.front = Some(Front {
            weather: "SNOW".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 2_000,
        });
        ws.advance_to(20 * TICK_MS); // 20 ticks = 1_040 ms of thaw charged
        let prep = ws.landmark_wire()["prep"].clone();
        assert_eq!(prep["weather"], serde_json::json!("SNOW"));
        assert_eq!(prep["kind"], serde_json::json!("THAW"));
        assert!(prep["ms_done"].as_u64().unwrap() > 0, "thaw step is charging");
        assert_eq!(prep["target_ms"], serde_json::json!(30_000));
    }

    /// worm#184 (J3) acceptance: the GARDEN profile activates at the existing
    /// server selection seam — a GARDEN world carries the bounded landmark
    /// block with the garden stage/socket vocabulary, and the unsupported
    /// front (HURRICANE — outside the garden roster) maps to neutral project
    /// behavior: an equal-duration trace matches the calm control exactly.
    #[test]
    fn garden_world_activates_the_landmark_with_neutral_unsupported_fronts() {
        let mut calm = World::new("GARDEN", 1337, 0, 1_000);
        let mut hw = World::new("GARDEN", 1337, 0, 1_000);
        // Proposal-free window: the injected front is the only weather.
        calm.living.director.next_at = u64::MAX / 2;
        hw.living.director.next_at = u64::MAX / 2;
        hw.living.director.front = Some(Front {
            weather: "HURRICANE".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 2_000,
        });
        calm.advance_to(40 * TICK_MS);
        hw.advance_to(40 * TICK_MS);

        // The garden vocabulary rides the existing wire block (J4/J5 read
        // this shape; stage/socket semantics published for the leaf's peers).
        let wire = hw.landmark_wire();
        assert_eq!(wire["profile"], serde_json::json!("GARDEN"));
        assert_eq!(wire["site_id"], serde_json::json!("garden:1337"));
        assert_eq!(wire["stage"]["name"], serde_json::json!("BOUGH"));
        assert_eq!(wire["renewed_module"], serde_json::json!("SIDE_WALK"));
        let bays = wire["bays"].as_array().expect("named sockets");
        assert_eq!(bays.len(), 6, "the whole tree carries named sockets");
        assert!(bays.contains(&serde_json::json!("PLANK_CROSSING")));
        assert_eq!(wire["dedication_marked"], serde_json::json!(false));

        // HURRICANE is neutral in the garden: equal-duration trace identical
        // to the calm control — no repair, no strip, no prep, no scar.
        let c = calm.living.landmark.as_ref().expect("calm landmark");
        let h = hw.living.landmark.as_ref().expect("hurricane landmark");
        assert_eq!(h.stage_work, c.stage_work, "HURRICANE maps to neutral");
        assert_eq!(h.pieces, c.pieces);
        assert_eq!(h.revision, c.revision);
        assert_eq!(h.phase, landmark::Phase::Working);
        assert!(h.prep.is_none() && h.repair.is_none() && h.last_scar.is_none());
    }

    /// worm#184 (J3) acceptance: the wire publishes the garden stage/socket
    /// semantics for J4/J5 — the LOAD prep step (snow loads the supports),
    /// the storm closing one exposed span (the repair names the affected
    /// socket, the pale splice follows) and the durable dedication mark
    /// (PETALS over a ready lantern dedication).
    #[test]
    fn garden_wire_publishes_load_prep_storm_spans_and_dedication_mark() {
        // SNOW loads the supports: the bounded LOAD prep step is published
        // (the state carries the weather; the profile decides the step).
        let mut w = World::new("GARDEN", 1337, 0, 1_000);
        w.living.director.next_at = u64::MAX / 2;
        w.living.director.front = Some(Front {
            weather: "SNOW".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 2_000,
        });
        w.advance_to(20 * TICK_MS);
        let prep = w.landmark_wire()["prep"].clone();
        assert_eq!(prep["weather"], serde_json::json!("SNOW"));
        assert_eq!(prep["kind"], serde_json::json!("LOAD"), "snow loads the supports");
        assert!(prep["ms_done"].as_u64().unwrap() > 0, "load step is charging");
        assert_eq!(prep["target_ms"], serde_json::json!(30_000));

        // STORM closes one exposed span: mid-crossing, the repair names
        // PLANK_CROSSING and the cleared storm leaves the pale splice. The
        // deep walk is per-tick (advance_to clamps at MAX_CATCHUP_TICKS);
        // assertions are diversion-robust (work captured before the front).
        let mut s = World::new("GARDEN", 1337, 0, 1_000);
        s.living.director.next_at = u64::MAX / 2;
        for t in 1..=7_700u64 {
            s.advance_to(t * TICK_MS);
        }
        let lm = s.living.landmark.as_ref().expect("landmark");
        assert_eq!(lm.stage, 3, "fixture: mid-CROSSING");
        let work_before = lm.stage_work;
        s.living.director.front = Some(Front {
            weather: "STORM".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 30_000,
        });
        for t in 7_701..=8_200u64 {
            s.advance_to(t * TICK_MS);
        }
        let mid = s.landmark_wire();
        assert_eq!(mid["phase"], serde_json::json!("REPAIRING"));
        assert_eq!(mid["affected"]["bay"], serde_json::json!("PLANK_CROSSING"),
            "the storm closes the exposed span");
        assert_eq!(mid["repair"]["bay"], serde_json::json!("PLANK_CROSSING"));
        let mid_lm = s.living.landmark.as_ref().expect("landmark");
        assert_eq!(mid_lm.stage_work, work_before,
            "in-flight crossing work is frozen (never erased) during the repair");
        for t in 8_201..=10_200u64 {
            s.advance_to(t * TICK_MS);
        }
        let wire = s.landmark_wire();
        assert_eq!(wire["last_scar"]["bay"], serde_json::json!("PLANK_CROSSING"),
            "the cleared storm leaves the pale splice");
        // The affected block persists (stable keys for I3/I4): it now names
        // the scarred socket and its seam at the current (working) phase.
        assert_eq!(wire["affected"]["bay"], serde_json::json!("PLANK_CROSSING"));
        assert_eq!(wire["affected"]["seam"], serde_json::json!("seam:1:4"));
        let lm = s.living.landmark.as_ref().expect("landmark");
        assert!(lm.stage_work >= work_before, "work resumes after the repair");
        assert_eq!(lm.phase, landmark::Phase::Working);

        // PETALS marks a ready dedication: the durable festival mark rides
        // the wire (work proceeds; the mark is never a gate).
        let mut p = World::new("GARDEN", 1337, 0, 1_000);
        p.living.director.next_at = u64::MAX / 2;
        for t in 1..=18_000u64 {
            p.advance_to(t * TICK_MS);
        }
        let lm = p.living.landmark.as_ref().expect("landmark");
        assert_eq!(lm.stage, 5, "fixture: mid-DEDICATION");
        assert!(!lm.dedication_marked, "nothing marked before PETALS");
        p.living.director.front = Some(Front {
            weather: "PETALS".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 30_000,
        });
        p.advance_to(18_002 * TICK_MS);
        let wire = p.landmark_wire();
        assert_eq!(wire["dedication_marked"], serde_json::json!(true),
            "PETALS marks a ready dedication");
        assert_eq!(wire["stage"]["name"], serde_json::json!("DEDICATION"));
        let lm = p.living.landmark.as_ref().expect("landmark");
        assert_eq!(lm.phase, landmark::Phase::Working, "the mark is not a gate");
    }

    /// worm#184 (J3): a pre-#184 GARDEN checkpoint (the block absent — the
    /// profile did not exist yet) parses and genesis-freshes at the first
    /// observed tick with the garden profile — elapsed from zero, never
    /// backdated. (Same lazy-genesis contract as the pre-#174 CYBER blob.)
    #[test]
    fn garden_pre184_blob_regenises_with_the_garden_profile() {
        let mut w = World::new("GARDEN", 42, 0, 0);
        for t in 1..=20u64 {
            w.advance_to(t * TICK_MS);
        }
        let mut blob: serde_json::Value =
            serde_json::from_str(&w.to_checkpoint().unwrap()).unwrap();
        blob["living"].as_object_mut().unwrap().remove("landmark");
        let mut parsed = World::from_checkpoint(&blob.to_string()).unwrap();
        assert!(parsed.living.landmark.is_none());
        for _ in 0..5 {
            parsed.step();
        }
        let lm = parsed.living.landmark.as_ref().expect("genesis at first tick");
        assert_eq!(lm.profile, "GARDEN");
        assert_eq!(lm.phase, landmark::Phase::Working);
        assert_eq!(lm.stage, 0);
        // floor(5*52*4/250) = 4 work units (worm#274 band 4×) — elapsed
        // starts at zero.
        assert_eq!(lm.stage_work, 4, "elapsed must start at zero (no backdating)");
        assert_eq!(lm.pieces, 0);
        assert_eq!(lm.revision, 0);
        assert!(!lm.dedication_marked);
    }

    /// worm#187 (K2) acceptance: the VOLCANO profile activates at the
    /// existing server selection seam — a VOLCANO world carries the bounded
    /// landmark block with the island's four-season/socket/channel
    /// vocabulary, and the unsupported front (HURRICANE — outside the
    /// volcano roster) maps to neutral project behavior: an equal-duration
    /// trace matches the calm control exactly.
    #[test]
    fn volcano_world_activates_the_landmark_with_neutral_unsupported_fronts() {
        let mut calm = World::new("VOLCANO", 1337, 0, 1_000);
        let mut hw = World::new("VOLCANO", 1337, 0, 1_000);
        // Proposal-free window: the injected front is the only weather.
        calm.living.director.next_at = u64::MAX / 2;
        hw.living.director.next_at = u64::MAX / 2;
        hw.living.director.front = Some(Front {
            weather: "HURRICANE".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 2_000,
        });
        calm.advance_to(40 * TICK_MS);
        hw.advance_to(40 * TICK_MS);

        // The island vocabulary rides the existing wire block (K3 reads this
        // shape: the season is the stage name, the channel is the renewal
        // set, the harbor is the storm's socket). The shelf is null before
        // the first wrap (additive field).
        let wire = hw.landmark_wire();
        assert_eq!(wire["profile"], serde_json::json!("VOLCANO"));
        assert_eq!(wire["site_id"], serde_json::json!("volcano:1337"));
        assert_eq!(wire["stage"]["name"], serde_json::json!("SPRING_RUNOFF"));
        assert_eq!(wire["renewed_module"], serde_json::json!("TONGUE_EAST"));
        let bays = wire["bays"].as_array().expect("named sockets");
        assert_eq!(bays.len(), 4, "the island carries named sockets");
        assert!(bays.contains(&serde_json::json!("HARBOR")));
        assert!(bays.contains(&serde_json::json!("SHORE_PATH")));
        assert!(wire["last_shelf"].is_null(), "no shelf before the first wrap");

        // HURRICANE is neutral in the volcano: equal-duration trace identical
        // to the calm control — no repair, no strip, no prep, no scar (the
        // client weatherSupport exclusion is honoured server-side).
        let c = calm.living.landmark.as_ref().expect("calm landmark");
        let h = hw.living.landmark.as_ref().expect("hurricane landmark");
        assert_eq!(h.stage_work, c.stage_work, "HURRICANE maps to neutral");
        assert_eq!(h.pieces, c.pieces);
        assert_eq!(h.revision, c.revision);
        assert_eq!(h.phase, landmark::Phase::Working);
        assert!(h.prep.is_none() && h.repair.is_none() && h.last_scar.is_none());
    }

    /// worm#187 (K2) acceptance: the wire publishes the island contract for
    /// K3 — ASHFALL loading the paths (bounded LOAD prep), the storm closing
    /// the harbor (the bounded repair names HARBOR; the cleared storm leaves
    /// the harbor scar + seam; a brief storm cannot flip the season) and the
    /// wrap cooling cycle 1's channel into the one durable shelf. The
    /// snapshot alone reconstructs the land story: `last_shelf.channel`
    /// (previous) + `renewed_module` (current).
    #[test]
    fn volcano_wire_publishes_seasons_channel_harbor_and_shelf() {
        // ASHFALL loads the paths: the bounded LOAD prep step is published
        // (the state carries the weather; the profile decides the step).
        let mut w = World::new("VOLCANO", 1337, 0, 1_000);
        w.living.director.next_at = u64::MAX / 2;
        w.living.director.front = Some(Front {
            weather: "ASHFALL".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 2_000,
        });
        w.advance_to(20 * TICK_MS);
        let prep = w.landmark_wire()["prep"].clone();
        assert_eq!(prep["weather"], serde_json::json!("ASHFALL"));
        assert_eq!(prep["kind"], serde_json::json!("LOAD"), "ash loads the paths");
        assert!(prep["ms_done"].as_u64().unwrap() > 0, "load step is charging");
        assert_eq!(prep["target_ms"], serde_json::json!(30_000));

        // STORM closes the harbor: reposition mid-AUTUMN_OVERFLOW with pure
        // advances (the worm#176 idiom — spring + summer complete on elapsed
        // at 315 s, then 60 s of autumn work), then let the world's own
        // ticks cross the storm. The repair names HARBOR; in-flight autumn
        // work is frozen (never erased); the cleared storm leaves the harbor
        // scar and its seam.
        let mut s = World::new("VOLCANO", 1337, 0, 1_000);
        let profile = landmark::landmark_profile_for("VOLCANO").expect("VOLCANO profile");
        let mut lm = landmark::genesis(&profile, "VOLCANO", s.seed);
        lm = landmark::advance(&lm, &profile, 315_000, None);
        assert_eq!(lm.stage, 2, "fixture: AUTUMN_OVERFLOW");
        lm = landmark::advance(&lm, &profile, 60_000, None);
        let work_before = lm.stage_work;
        s.living.landmark = Some(lm);
        s.living.director.next_at = u64::MAX / 2;
        s.living.director.front = Some(Front {
            weather: "STORM".to_string(),
            baseline: "CLEAR".to_string(),
            starts_at: 0,
            ends_at: 30_000,
        });
        s.advance_to(TICK_MS);
        let mid = s.landmark_wire();
        assert_eq!(mid["phase"], serde_json::json!("REPAIRING"));
        assert_eq!(mid["affected"]["bay"], serde_json::json!("HARBOR"),
            "the storm closes the harbor");
        assert_eq!(mid["repair"]["bay"], serde_json::json!("HARBOR"));
        let mid_lm = s.living.landmark.as_ref().expect("landmark");
        assert_eq!(mid_lm.stage_work, work_before,
            "in-flight autumn work is frozen (never erased) during the repair");
        assert_eq!(mid_lm.stage, 2, "a brief storm cannot flip the season");
        // The 90 s repair completes even once the front clears; work resumes.
        for t in 2..=2_000u64 {
            s.advance_to(t * TICK_MS);
        }
        let wire = s.landmark_wire();
        assert_eq!(wire["last_scar"]["bay"], serde_json::json!("HARBOR"),
            "the cleared storm leaves the harbor scar");
        assert_eq!(wire["last_scar"]["id"], serde_json::json!("scar:1:3"));
        // The affected block persists (stable keys for I3/I4): the durable
        // seam names the repair at the current (working) phase.
        assert_eq!(wire["affected"]["seam"], serde_json::json!("seam:1:3"));
        let lm = s.living.landmark.as_ref().expect("landmark");
        assert!(lm.stage_work >= work_before, "work resumes after the repair");
        assert_eq!(lm.stage, 2, "the season did not flip");
        assert_eq!(lm.phase, landmark::Phase::Working);

        // The wrap cools cycle 1's channel into the one durable shelf:
        // reposition to the last tick of the hold, then let the world's own
        // tick cross the renewal.
        let mut r = World::new("VOLCANO", 1337, 0, 1_000);
        let mut lm = landmark::genesis(&profile, "VOLCANO", r.seed);
        lm = landmark::advance(&lm, &profile, 1_935_000 - TICK_MS, None);
        assert_eq!(lm.phase, landmark::Phase::Holding, "fixture: end of the hold");
        r.living.landmark = Some(lm);
        r.living.director.next_at = u64::MAX / 2;
        r.advance_to(TICK_MS); // +52 ms → the hold ends → the wrap cools.
        let wire = r.landmark_wire();
        assert_eq!(wire["last_shelf"]["id"], serde_json::json!("shelf:1:5"));
        assert_eq!(wire["last_shelf"]["channel"], serde_json::json!("TONGUE_EAST"));
        assert_eq!(wire["last_shelf"]["cycle"], serde_json::json!(1));
        assert_eq!(wire["last_shelf"]["revision"], serde_json::json!(5));
        assert_eq!(wire["renewed_module"], serde_json::json!("TONGUE_EAST"),
            "cycle 2 re-overflow EAST (same-flank)");
        // Snapshot-only reconstruction (what K3 reads): previous cooled
        // shelf + current channel — the island's land story from one block.
        assert_eq!(
            (
                wire["last_shelf"]["channel"].as_str().unwrap(),
                wire["renewed_module"].as_str().unwrap()
            ),
            ("TONGUE_EAST", "TONGUE_EAST")
        );
        let lm = r.living.landmark.as_ref().expect("landmark");
        assert_eq!((lm.cycle, lm.phase), (2, landmark::Phase::Working));
        assert_eq!(lm.pieces, 8, "no hard reset: the completed core carried on");
    }

    /// worm#187 (K2): a pre-#187 VOLCANO checkpoint (the block absent — the
    /// profile did not exist yet) parses and genesis-freshes at the first
    /// observed tick with the volcano profile — elapsed from zero, never
    /// backdated, no shelf before the first wrap. (Same lazy-genesis
    /// contract as the pre-#174 CYBER and pre-#184 GARDEN blobs.)
    #[test]
    fn volcano_pre187_blob_regenises_with_the_volcano_profile() {
        let mut w = World::new("VOLCANO", 42, 0, 0);
        for t in 1..=20u64 {
            w.advance_to(t * TICK_MS);
        }
        let mut blob: serde_json::Value =
            serde_json::from_str(&w.to_checkpoint().unwrap()).unwrap();
        blob["living"].as_object_mut().unwrap().remove("landmark");
        let mut parsed = World::from_checkpoint(&blob.to_string()).unwrap();
        assert!(parsed.living.landmark.is_none());
        for _ in 0..5 {
            parsed.step();
        }
        let lm = parsed.living.landmark.as_ref().expect("genesis at first tick");
        assert_eq!(lm.profile, "VOLCANO");
        assert_eq!(lm.phase, landmark::Phase::Working);
        assert_eq!(lm.stage, 0);
        // floor(5*52*4/250) = 4 work units (worm#274 band 4×) — elapsed
        // starts at zero.
        assert_eq!(lm.stage_work, 4, "elapsed must start at zero (no backdating)");
        assert_eq!(lm.pieces, 0);
        assert_eq!(lm.revision, 0);
        assert!(lm.last_shelf.is_none(), "no shelf before the first wrap");
    }

    /// worm#177 acceptance: ordinary building-mutation counts and the seeded
    /// RNG are unaffected by the weather→work lane. The landmark reducer takes
    /// no RNG (`advance(state, profile, elapsed, front)`) and `step_living_landmark`
    /// writes only `living.landmark` + `landmark_dirty` — never the ledger,
    /// never `living.rng`. So two worlds with *different* seeds but the same
    /// injected front schedule evolve the landmark identically; only the
    /// `(theme, seed)` site provenance differs. (The COAT/DAMAGE weather lanes
    /// are a separate pre-existing mechanism that does draw from `living.rng`;
    /// they are out of scope for this leaf.)
    #[test]
    fn landmark_weather_evolution_is_rng_and_ledger_independent() {
        let run = |seed: i32| {
            let mut w = World::new("CYBER", seed, 0, 1_000);
            w.living.director.front = Some(Front {
                weather: "STORM".to_string(),
                baseline: "CLEAR".to_string(),
                starts_at: 0,
                ends_at: 250,
            });
            w.advance_to(400 * TICK_MS);
            w.living.landmark.clone().expect("landmark active")
        };
        let a = run(1337);
        let b = run(9999); // a different seed ⇒ a different world RNG stream
        // Only the site provenance differs — the seed is a naming key, never
        // an input to the weather→work evolution.
        assert_ne!(a.site.site_id, b.site.site_id);
        assert_eq!(a.site.site_id, landmark::site_id("CYBER", 1337));
        assert_eq!(b.site.site_id, landmark::site_id("CYBER", 9999));
        // Forcing provenance equal, the full landmark states are identical:
        // building-mutation counts (pieces / revision / stage_work), the repair
        // in flight, the carry and the applied-front ring all evolve the same
        // across seeds — the weather lane cannot perturb them.
        let mut a2 = a;
        a2.site = b.site.clone();
        assert_eq!(a2, b, "landmark weather evolution must be RNG-independent");
        // The reducer is a pure function: identical inputs ⇒ identical output,
        // with no hidden RNG or state between calls.
        let profile = landmark::landmark_profile_for("CYBER").unwrap();
        let state = landmark::genesis(&profile, "CYBER", 1337);
        let front = landmark::front_signal_of("STORM", 0);
        assert_eq!(
            landmark::advance(&state, &profile, 10_000, front),
            landmark::advance(&state, &profile, 10_000, front),
            "advance must be a pure function of its inputs"
        );
    }

    /// Unrelated themes stay absent: the theme-policy seam keeps the
    /// landmark out of state, checkpoint and snapshot for every theme
    /// without an activated profile, while the simulation itself runs
    /// normally.
    #[test]
    fn unrelated_themes_carry_no_landmark() {
        // worm#184 activated GARDEN and worm#187 activated VOLCANO at the
        // seam; the absent-landmark contract is now proven on a theme whose
        // leaf has not landed (MATRIX).
        let mut g = World::new("MATRIX", 42, 0, 0);
        for t in 1..=800u64 {
            g.advance_to(t * TICK_MS);
        }
        assert!(g.living.landmark.is_none());
        assert!(!g.landmark_dirty);
        let snap = g.snapshot(0, "ok");
        assert!(snap["living"]["landmark"].is_null());
        // The world itself evolved normally (no landmark code path ran).
        assert_eq!(g.living.director.clock, 800);
        // Checkpoint round-trip keeps the block absent.
        let cp = g.to_checkpoint().unwrap();
        let b = World::from_checkpoint(&cp).unwrap();
        assert!(b.living.landmark.is_none());
    }

    // -- worm#176: who changed the project and what they actually did ---------
    //
    // Deterministic native fixtures with explicit clock inputs: each test
    // repositions the landmark clock with pure `landmark::advance` calls
    // (no wall time), makes the cast's availability explicit, then lets the
    // world's own tick cross the boundary. What is proven by tests: the
    // trigger detection, rotation, eligibility, role consequences, the
    // capped delay, reload safety and the wire shape. What is NOT proven
    // here: a real KV read (the checkpoint round-trip below uses the same
    // serde path the route uses, but the live Spin KV is deploy-side).

    /// Deterministic clock fixture: place the landmark one work unit short
    /// of a cumulative stage boundary. worm#274: the sparse band delivers
    /// the first `EARLY_BAND_PIECES` pieces at `EARLY_RATE_NUM`× the base
    /// rate, so the elapsed that lands one unit short is no longer
    /// `units × WORK_DEN − TICK_MS`. Invert the banded work curve instead:
    /// the band covers `band_units = EARLY_BAND_PIECES × piece_work` units at
    /// `EARLY_RATE_NUM`×, then base rate. We want cumulative work
    /// `units − 1` with remainder `WORK_DEN − TICK_MS` (198), so the next
    /// tick delivers exactly the last unit and the boundary is crossed in one
    /// step (the tick's delivery — base 52 or banded 208 work-ms plus the
    /// 198 remainder — lands the boundary unit exactly). Recorded outcomes
    /// ride along — the fixture repositions the clock, never the history.
    fn place_one_unit_before_boundary(w: &mut World, units: u64) {
        let profile = landmark::landmark_profile_for("CYBER").expect("CYBER profile");
        let target = units - 1;
        let band_units = landmark::EARLY_BAND_PIECES * profile.piece_work;
        let remainder = landmark::WORK_DEN - TICK_MS;
        let elapsed = if target <= band_units {
            // Entirely inside the band: work = elapsed × EARLY_RATE_NUM / WORK_DEN.
            (target * landmark::WORK_DEN + remainder) / landmark::EARLY_RATE_NUM
        } else {
            // Band covers band_units at EARLY_RATE_NUM×, then base rate.
            let band_ms = band_units * landmark::WORK_DEN / landmark::EARLY_RATE_NUM;
            band_ms + (target - band_units) * landmark::WORK_DEN + remainder
        };
        let mut s = landmark::advance(
            &landmark::genesis(&profile, "CYBER", w.seed),
            &profile,
            elapsed,
            None,
        );
        let ring = w
            .living
            .landmark
            .as_ref()
            .map(|old| old.recent_outcomes.clone())
            .unwrap_or_default();
        s.recent_outcomes = ring;
        w.living.landmark = Some(s);
    }

    /// Deterministic clock fixture: cycle complete (quiet hold armed to end
    /// on the next tick), so one step renews the site.
    fn place_at_hold_end(w: &mut World) {
        let profile = landmark::landmark_profile_for("CYBER").expect("CYBER profile");
        let cycle_work_ms = profile.cycle_work_ms();
        let mut s = landmark::advance(
            &landmark::genesis(&profile, "CYBER", w.seed),
            &profile,
            cycle_work_ms,
            None,
        );
        assert_eq!(s.phase, landmark::Phase::Holding);
        s.hold_elapsed_ms = profile.hold_ms - TICK_MS;
        let ring = w
            .living
            .landmark
            .as_ref()
            .map(|old| old.recent_outcomes.clone())
            .unwrap_or_default();
        s.recent_outcomes = ring;
        w.living.landmark = Some(s);
    }

    /// Fixture: the whole cast is available for work (fresh IDLE, not
    /// sheltered). Work is assigned off the existing resident state, so the
    /// test states that state explicitly.
    fn make_cast_available(w: &mut World) {
        for r in w.living.residents.iter_mut() {
            r.state = "IDLE".to_string();
            r.sheltered = false;
            r.target = None;
            r.target_kind = None;
        }
    }

    /// Fixture: the whole cast is unavailable — sheltered from a peak front
    /// except the ANOMALY, which the test then also marks mid-task.
    fn make_cast_sheltered(w: &mut World) {
        for (i, r) in w.living.residents.iter_mut().enumerate() {
            r.sheltered = CAST_SHELTERS[i];
            r.state = if r.sheltered { "SHELTER" } else { "INVESTIGATE" }.to_string();
            r.target = None;
            r.target_kind = None;
        }
    }

    /// A real stage transition records one bounded outcome against it: the
    /// rotation head (cast order HERO first) is on duty with its actual
    /// server id/name/archetype, the theme-facing action key describes the
    /// transition, and the residents themselves are never mutated.
    #[test]
    fn landmark_stage_transition_records_rotation_actor() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut w, 1440); // Foundation boundary.
        make_cast_available(&mut w);
        w.step(); // crosses the boundary → revision bump → outcome.
        let lm = w.living.landmark.as_ref().expect("CYBER landmark");
        assert_eq!(lm.revision, 1);
        assert_eq!(lm.stage, 1, "mid-cycle stage bump stays Working");
        assert_eq!(lm.phase, landmark::Phase::Working);
        assert_eq!(lm.recent_outcomes.len(), 1);
        let o = &lm.recent_outcomes[0];
        assert_eq!(o.action, landmark::OutcomeAction::StageComplete);
        assert_eq!(o.archetype, "HERO", "rotation 0 → the cast head");
        assert_eq!(o.resident_id, w.living.residents[0].id);
        assert_eq!(o.resident_name, w.living.residents[0].name);
        assert_eq!(o.change_id, "chg:1:1:stage");
        assert_eq!(o.id, "out:1:1");
        assert_eq!(o.cycle, 1);
        assert_eq!(o.revision, 1);
        assert_eq!(o.delay_ms, 0, "a stage completion imposes no delay");
        assert!(!o.detail.is_empty());
        assert_eq!(o.at_ms, landmark::processed_elapsed_ms(lm));
        assert_eq!(w.living.work_rotation, 1, "the rotation advanced once");
        // The visible crew keeps its own routine: the assignment invented
        // no work state and sheltered nobody (no front is out on this tick).
        assert!(w.living.residents.iter().all(|r| {
            matches!(r.state.as_str(), "IDLE" | "WANDER" | "INVESTIGATE" | "VISIT" | "SHELTER")
                && !r.sheltered
        }));
    }

    /// worm#274 force seam: `force_next_landmark_event` lands the landmark's
    /// next visible transition exactly — the band-aware `ms_to_next_change`
    /// computes the precise milliseconds and the chunk-invariant reducer
    /// delivers them in one step, so a fresh site completes FOUNDATION (two
    /// banded pieces) and records the real outcome through the same rotation
    /// gates as the tick path.
    #[test]
    fn force_next_landmark_event_lands_exact_transition() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        // Genesis the lazy landmark so the pre-state assertions are defined.
        let profile = landmark::landmark_profile_for("CYBER").expect("CYBER profile");
        w.living.landmark = Some(landmark::genesis(&profile, "CYBER", w.seed));
        let lm = w.living.landmark.as_ref().expect("landmark");
        assert_eq!(lm.revision, 0);
        assert_eq!(lm.pieces, 0);
        assert_eq!(lm.stage, 0);
        assert!(landmark::early_cadence_active(lm), "a fresh site is in the early band");
        make_cast_available(&mut w);
        let change = w.force_next_landmark_event().expect("a transition lands");
        let lm = w.living.landmark.as_ref().expect("landmark");
        assert_eq!(lm.revision, 1, "FOUNDATION completed exactly");
        assert_eq!(lm.stage, 1, "advanced to CORES — no overshoot into a second stage");
        assert_eq!(lm.pieces, 2, "the two banded FOUNDATION pieces landed");
        assert_eq!(change.kind, landmark::ChangeKind::Stage);
        assert!(change.id.starts_with("chg:"), "deterministic change id: {}", change.id);
        // The force path records the outcome through the same gates as the
        // tick path (an available cast was ensured above).
        let o = lm.recent_outcomes.last().expect("outcome recorded");
        assert_eq!(o.change_id, change.id);
    }

    /// worm#274 force seam: `force_front` validates the weather against the
    /// server front pool and places the front at the current director clock
    /// with the natural maximum duration. AURORA is deliberately NOT in the
    /// pool (it can never become a forced front); RAIN is.
    #[test]
    fn force_front_sets_the_front_and_validates_weather() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        assert!(w.force_front("AURORA").is_err(), "AURORA is not a server front");
        assert!(w.living.director.front.is_none(), "a rejected force changes nothing");
        let f = w.force_front("RAIN").expect("RAIN is a valid front");
        let active = w.living.director.front.as_ref().expect("front set");
        assert_eq!(active.weather, "RAIN");
        assert_eq!(active.starts_at, f.starts_at);
        assert_eq!(active.ends_at - active.starts_at, FRONT_MAX_TICKS);
        // The chronicle recorded the forced front (honest feed).
        assert!(
            w.living
                .feed
                .iter()
                .any(|r| r.kind == "WORLD_FRONT" && r.weather.as_deref() == Some("RAIN")),
            "the forced front rides the feed"
        );
    }

    /// worm#274 pacing probe: on a sparse site the banded early cadence must
    /// land the first visible piece well inside the ~30-60 s observation
    /// window. Steps the real server world clock one TICK_MS tick at a time
    /// with the director parked (proposal-free, so no front interferes) and
    /// records the first tick the site shows a durable piece.
    #[test]
    fn first_visible_piece_lands_within_observation_window() {
        let mut w = World::new("CYBER", 1337, 0, 0);
        w.living.director.next_at = u64::MAX; // proposal-free: isolate the band
        let p0 = w.living.landmark.as_ref().map(|l| l.pieces).unwrap_or(0);
        assert_eq!(p0, 0, "a fresh site starts with no durable pieces");
        let mut landed_ms: Option<u64> = None;
        for t in 1..=1200u64 {
            let now = t * TICK_MS;
            w.advance_to(now);
            let p = w.living.landmark.as_ref().map(|l| l.pieces).unwrap_or(0);
            if p >= 1 {
                landed_ms = Some(now);
                break;
            }
        }
        let ms = landed_ms.expect("the first piece lands inside the 1200-tick window");
        // Band rate: EARLY_RATE_NUM (4) units per WORK_DEN (250) ms; one piece
        // is piece_work (720) units => 45 000 ms. At 52 ms tick granularity the
        // install lands on the first tick with elapsed >= 45 000 ms (tick 866 =
        // 45 072 ms). The old base cadence needed 180 000 ms (3 min) for the
        // same first piece — the whole point of worm#274.
        assert!(
            ms >= 44_000 && ms <= 46_000,
            "first visible piece at {} ms (band lands ~45 s; base cadence was 180 s)",
            ms
        );
    }

    /// The cycle-complete stage bump is the hold trigger: the occupied hold
    /// is secured (SECURED_HOLD), not a plain stage completion.
    #[test]
    fn landmark_hold_transition_secures_the_hold() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut w, 5760); // cycle work complete.
        make_cast_available(&mut w);
        w.step();
        let lm = w.living.landmark.as_ref().expect("CYBER landmark");
        assert_eq!(lm.phase, landmark::Phase::Holding);
        assert_eq!(lm.revision, 5, "all five CYBER stage bumps (worm#177)");
        let o = lm.recent_outcomes.last().expect("one outcome");
        assert_eq!(o.action, landmark::OutcomeAction::SecuredHold);
        assert_eq!(o.change_id, "chg:1:5:stage");
        assert_eq!(o.id, "out:1:5");
        assert_eq!(o.delay_ms, 0);
    }

    /// A finished storm repair is credited as care — even with the VILLAIN
    /// on duty. The storm is never blamed on a villain: no diversion, no
    /// delay, and the scar keeps its weather provenance.
    #[test]
    fn landmark_repair_completion_is_never_blamed_on_a_villain() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        let profile = landmark::landmark_profile_for("CYBER").expect("CYBER profile");
        // Explicit clock + weather fixture: mid-repair, one unit from
        // completion, caused by a STORM front (provenance on the state).
        let mut s = landmark::advance(
            &landmark::genesis(&profile, "CYBER", w.seed),
            &profile,
            50_000,
            None,
        );
        s.phase = landmark::Phase::Repairing;
        s.repair = Some(landmark::RepairState {
            work: profile.repair_work - 1,
            weather: landmark::FrontWeather::Storm,
            bay: profile.bay_of_stage(s.stage).to_string(),
        });
        w.living.landmark = Some(s);
        w.living.work_rotation = 1; // cast order: VILLAIN is next on duty.
        make_cast_available(&mut w);
        // The repair finishes within a few ticks (360-unit target, 1 unit
        // short): bounded loop, never an unbounded wait.
        let mut steps = 0;
        while w
            .living
            .landmark
            .as_ref()
            .expect("landmark")
            .phase
            == landmark::Phase::Repairing
            && steps < 100
        {
            w.step();
            steps += 1;
        }
        let lm = w.living.landmark.as_ref().expect("CYBER landmark");
        assert_ne!(lm.phase, landmark::Phase::Repairing, "repair completed");
        assert!(steps <= 100);
        let o = lm.recent_outcomes.last().expect("one outcome");
        assert_eq!(o.action, landmark::OutcomeAction::CompletedRepair);
        assert_eq!(o.archetype, "VILLAIN", "on duty — but never the blame");
        assert_eq!(o.change_id, "chg:1:1:repair");
        assert_eq!(o.delay_ms, 0, "a repair imposes no diversion delay");
        assert_eq!(
            lm.last_scar.as_ref().expect("scar").weather,
            landmark::FrontWeather::Storm,
            "the storm's provenance stays on the scar"
        );
        assert_eq!(w.living.landmark_delay_ticks, 0);
        assert_eq!(w.living.diverted_cycle, 0, "no diversion was armed");
    }

    /// The VILLAIN diverts one decorative shipment with a capped delay:
    /// timing measurably differs from a no-actor control (the site freezes
    /// for exactly the bounded window, then resumes — no deadlock), the
    /// diversion lands at most once per cycle, and a new cycle re-arms it.
    #[test]
    fn villain_diversion_delays_bounded_once_per_cycle() {
        let delay_ms = LANDMARK_DIVERSION_DELAY_TICKS * TICK_MS;
        // Actor world: VILLAIN on duty at the Foundation boundary.
        let mut actor = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut actor, 1440);
        actor.living.work_rotation = 1; // VILLAIN.
        make_cast_available(&mut actor);
        actor.step();
        let o = actor
            .living
            .landmark
            .as_ref()
            .expect("landmark")
            .recent_outcomes
            .last()
            .expect("diversion outcome")
            .clone();
        assert_eq!(o.action, landmark::OutcomeAction::DivertedShipment);
        assert_eq!(o.archetype, "VILLAIN");
        assert_eq!(o.delay_ms, delay_ms, "the capped delay rides the outcome");
        assert_eq!(actor.living.diverted_cycle, 1);
        assert_eq!(
            actor.living.landmark_delay_ticks,
            LANDMARK_DIVERSION_DELAY_TICKS,
            "the delay window is armed"
        );

        // No-actor control: identical world, cast unavailable.
        let mut control = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut control, 1440);
        make_cast_sheltered(&mut control);
        control.step();
        assert!(control
            .living
            .landmark
            .as_ref()
            .expect("landmark")
            .recent_outcomes
            .is_empty());

        // The transition itself happened in BOTH worlds (the reducer owns
        // progress — the actor never gates it).
        assert_eq!(actor.living.landmark.as_ref().unwrap().revision, 1);
        assert_eq!(control.living.landmark.as_ref().unwrap().revision, 1);

        // Timing differs from the control for exactly the capped window:
        // the same number of steps, but the actor's delay ticks charge
        // nothing while the control keeps accruing.
        for _ in 0..LANDMARK_DIVERSION_DELAY_TICKS {
            actor.step();
            control.step();
        }
        let a_ms = landmark::processed_elapsed_ms(actor.living.landmark.as_ref().unwrap());
        let c_ms = landmark::processed_elapsed_ms(control.living.landmark.as_ref().unwrap());
        assert_eq!(c_ms - a_ms, delay_ms, "the diversion froze exactly its cap");
        assert_eq!(actor.living.landmark_delay_ticks, 0);

        // Progress resumes after the window (no repeated-delay deadlock).
        let before = landmark::processed_elapsed_ms(actor.living.landmark.as_ref().unwrap());
        actor.step();
        let after = landmark::processed_elapsed_ms(actor.living.landmark.as_ref().unwrap());
        assert_eq!(after - before, TICK_MS, "the clock resumes after the cap");

        // Once per cycle: the same VILLAIN at the next boundary in the same
        // cycle falls back to the plain stage action — no second delay.
        actor.living.work_rotation = 1; // force VILLAIN on duty again.
        place_one_unit_before_boundary(&mut actor, 3600); // Frame boundary.
        make_cast_available(&mut actor);
        actor.step();
        let lm = actor.living.landmark.as_ref().unwrap();
        let o2 = lm.recent_outcomes.last().expect("second outcome");
        assert_eq!(o2.action, landmark::OutcomeAction::StageComplete);
        assert_eq!(o2.delay_ms, 0);
        assert_eq!(lm.revision, 3);
        assert_eq!(actor.living.landmark_delay_ticks, 0);

        // A new cycle re-arms the diversion (the gate is per cycle).
        place_at_hold_end(&mut actor);
        actor.living.work_rotation = 1; // VILLAIN again.
        make_cast_available(&mut actor);
        actor.step(); // renewal → cycle 2.
        let lm = actor.living.landmark.as_ref().unwrap();
        let o3 = lm.recent_outcomes.last().expect("renewal outcome");
        assert_eq!(o3.action, landmark::OutcomeAction::DivertedShipment);
        assert_eq!(lm.cycle, 2);
        assert_eq!(actor.living.diverted_cycle, 2);
    }

    /// The ANOMALY occasionally leaves an odd harmless detail: deterministic
    /// from the transition's own identity, zero delay, at most one per cycle.
    #[test]
    fn anomaly_leaves_one_harmless_odd_detail_per_cycle() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut w, 1440);
        w.living.work_rotation = 3; // ANOMALY (cast order index 3).
        make_cast_available(&mut w);
        w.step();
        let lm = w.living.landmark.as_ref().expect("CYBER landmark");
        let o = lm.recent_outcomes.last().expect("odd detail outcome");
        assert_eq!(o.action, landmark::OutcomeAction::OddDetail);
        assert_eq!(o.archetype, "ANOMALY");
        assert!(
            ODD_DETAILS.contains(&o.detail.as_str()),
            "the detail is one of the fixed harmless oddities: {}",
            o.detail
        );
        // (cycle 1 + revision 1) % 4 picks the deterministic oddity.
        assert_eq!(o.detail, ODD_DETAILS[(1 + 1) % ODD_DETAILS.len()]);
        assert_eq!(o.delay_ms, 0, "harmless: no delay");
        assert_eq!(w.living.landmark_delay_ticks, 0);
        assert_eq!(w.living.odd_detail_cycle, 1);

        // Same cycle, ANOMALY on duty again: no second detail — the plain
        // stage action stands (occasional, not per-event).
        w.living.work_rotation = 3;
        place_one_unit_before_boundary(&mut w, 3600);
        make_cast_available(&mut w);
        w.step();
        let lm = w.living.landmark.as_ref().unwrap();
        let o2 = lm.recent_outcomes.last().expect("second outcome");
        assert_eq!(o2.action, landmark::OutcomeAction::StageComplete);
        assert_eq!(w.living.odd_detail_cycle, 1);
        assert_eq!(lm.revision, 3);
    }

    /// No credit to a sheltered/busy cast, and ordinary progress regardless:
    /// with nobody eligible the ring stays empty and the landmark evolves
    /// exactly like the all-available world minus its (non-gating) record.
    #[test]
    fn sheltered_or_busy_cast_records_nothing_and_progress_is_ordinary() {
        let mut none = World::new("CYBER", 1337, 0, 1_000);
        let mut all = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut none, 1440);
        place_one_unit_before_boundary(&mut all, 1440);
        make_cast_sheltered(&mut none); // SHELTER×3 + mid-task ANOMALY.
        make_cast_available(&mut all);
        // The fixture's unavailability is real: nobody on the `none` cast
        // is eligible (checked before the tick — the routine owns motion).
        assert!(none.living.residents.iter().all(|r| !resident_available(r)));
        none.step();
        all.step();
        let nl = none.living.landmark.as_ref().unwrap();
        let al = all.living.landmark.as_ref().unwrap();
        assert!(nl.recent_outcomes.is_empty(), "no eligible cast → no actor");
        assert_eq!(nl.revision, al.revision, "progress is never gated");
        assert_eq!(nl.pieces, al.pieces);
        assert_eq!(nl.stage_work, al.stage_work);
        assert_eq!(nl.phase, al.phase);
        assert_eq!(nl.revision, 1);
        assert_eq!(al.recent_outcomes.len(), 1);
    }

    /// The rotation skips unavailable residents and never credits a
    /// sheltered one: three sheltered + one available lands on the
    /// available ANOMALY.
    #[test]
    fn rotation_skips_unavailable_residents_never_credits_sheltered() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut w, 1440);
        make_cast_sheltered(&mut w);
        // Un-shelter the ANOMALY (the one resident that never shelters).
        w.living.residents[3].sheltered = false;
        w.living.residents[3].state = "IDLE".to_string();
        w.step();
        let o = w
            .living
            .landmark
            .as_ref()
            .unwrap()
            .recent_outcomes
            .last()
            .expect("outcome")
            .clone();
        assert_eq!(o.resident_id, 3, "the rotation skipped to the only eligible resident");
        assert_eq!(o.archetype, "ANOMALY");
        assert_eq!(o.action, landmark::OutcomeAction::OddDetail);
    }

    /// No duplicate outcome after reload: the checkpoint round-trip carries
    /// the ring and the persisted last_change id, so the reloaded world's
    /// delta detection sees no new transition and records nothing twice.
    #[test]
    fn outcome_is_not_duplicated_after_reload() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut w, 1440);
        make_cast_available(&mut w);
        w.step();
        let before = w.living.landmark.clone().unwrap();
        assert_eq!(before.recent_outcomes.len(), 1);
        let cp = w.to_checkpoint().unwrap();
        assert!(cp.contains("recent_outcomes"), "the ring is checkpointed");
        let mut re = World::from_checkpoint(&cp).unwrap();
        assert_eq!(re.living.landmark.as_ref().unwrap().recent_outcomes.len(), 1);
        // Keep stepping well past the same transition window: the persisted
        // last_change id means no re-record, and no new transition lands
        // (Frame needs 2160 units; 50 ticks deliver ~10).
        for _ in 0..50 {
            re.step();
        }
        let lm = re.living.landmark.as_ref().unwrap();
        assert_eq!(lm.recent_outcomes.len(), 1, "no duplicate outcome after reload");
        assert_eq!(lm.recent_outcomes[0].id, "out:1:1");
        assert_eq!(lm.last_change.as_ref().unwrap().id, "chg:1:1:stage");
        // The reloaded world keeps progressing ordinarily.
        assert!(lm.stage_work > 0);
    }

    /// Pure elapsed catch-up records no actor: quiet work inside a stage
    /// (elapsed charged, no transition) and same-timestamp replays (zero
    /// elapsed) both leave the ring empty.
    #[test]
    fn pure_elapsed_catchup_records_no_actor() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        let profile = landmark::landmark_profile_for("CYBER").expect("CYBER profile");
        // Mid-stage fixture: 25 s elapsed → 400 units at worm#274's band
        // rate (4×), far from any boundary (Foundation needs 1440).
        let s = landmark::advance(
            &landmark::genesis(&profile, "CYBER", w.seed),
            &profile,
            25_000,
            None,
        );
        assert_eq!(s.stage_work, 400);
        w.living.landmark = Some(s);
        // No director fronts can interfere inside the test window.
        w.living.director.next_at = u64::MAX / 2;
        make_cast_available(&mut w);
        for _ in 0..500 {
            w.step(); // +26 s total: 816 units at the band rate — still quiet work.
        }
        let lm = w.living.landmark.as_ref().unwrap();
        assert_eq!(lm.stage_work, 816);
        assert_eq!(lm.revision, 0, "no transition → no outcome");
        assert!(lm.recent_outcomes.is_empty(), "no actor for pure elapsed");
        // Same-timestamp replay: zero elapsed is a strict no-op here too.
        let snap_before = lm.recent_outcomes.len();
        w.advance_to(w.last_tick_ms); // delta 0 → no ticks.
        assert_eq!(w.living.landmark.as_ref().unwrap().recent_outcomes.len(), snap_before);
    }

    /// The bounded snapshot wire carries the ring with theme-facing action
    /// keys, the actual server resident identity and the transition's stable
    /// change id — alongside the last-change id, bounded by OUTCOME_RING.
    #[test]
    fn landmark_wire_carries_outcomes_with_action_keys() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        place_one_unit_before_boundary(&mut w, 1440);
        make_cast_available(&mut w);
        w.step();
        let wire = w.landmark_wire();
        let arr = wire["recent_outcomes"].as_array().expect("ring on the wire");
        assert_eq!(arr.len(), 1);
        assert!(arr.len() <= landmark::OUTCOME_RING, "bounded");
        assert_eq!(arr[0]["action"], serde_json::json!("STAGE_COMPLETE"));
        assert_eq!(
            arr[0]["resident_name"],
            serde_json::json!(w.living.residents[0].name)
        );
        assert_eq!(arr[0]["archetype"], serde_json::json!("HERO"));
        assert_eq!(arr[0]["change_id"], serde_json::json!("chg:1:1:stage"));
        assert_eq!(arr[0]["id"], serde_json::json!("out:1:1"));
        assert!(arr[0]["at_ms"].is_number());
        assert_eq!(arr[0]["delay_ms"], serde_json::json!(0));
        // The last-change id rides next to it.
        assert_eq!(wire["last_change"]["id"], serde_json::json!("chg:1:1:stage"));
        // The snapshot exposes the same bounded block.
        let snap = w.snapshot(0, "ok");
        assert_eq!(snap["living"]["landmark"], wire);
    }

    /// A pre-#176 v2 blob (no work-record fields) parses with the additive
    /// defaults — rotation at the cast head, no delay armed, no cycle gates
    /// fired — and the world keeps working from it. No CHECKPOINT_VERSION
    /// bump.
    #[test]
    fn pre_176_v2_blob_parses_with_work_record_defaults() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        w.living.director.next_at = u64::MAX / 2; // no fronts interfere.
        for t in 1..=200u64 {
            w.advance_to(t * TICK_MS);
        }
        let mut blob: serde_json::Value =
            serde_json::from_str(&w.to_checkpoint().unwrap()).unwrap();
        let living = blob["living"].as_object_mut().unwrap();
        living.remove("work_rotation");
        living.remove("landmark_delay_ticks");
        living.remove("diverted_cycle");
        living.remove("odd_detail_cycle");
        if let Some(lm) = living.get_mut("landmark").and_then(|v| v.as_object_mut()) {
            lm.remove("recent_outcomes");
        }
        let mut parsed = World::from_checkpoint(&blob.to_string()).expect("pre-#176 v2 blob parses");
        assert_eq!(parsed.living.work_rotation, 0);
        assert_eq!(parsed.living.landmark_delay_ticks, 0);
        assert_eq!(parsed.living.diverted_cycle, 0);
        assert_eq!(parsed.living.odd_detail_cycle, 0);
        assert!(parsed.living.landmark.as_ref().unwrap().recent_outcomes.is_empty());
        // The parsed world evolves normally (the landmark kept its clock).
        let rev_before = parsed.living.landmark.as_ref().unwrap().revision;
        for _ in 0..50 {
            parsed.step();
        }
        let lm = parsed.living.landmark.as_ref().unwrap();
        assert_eq!(lm.revision, rev_before, "quiet work inside a stage");
        assert!(lm.recent_outcomes.is_empty());
    }

    /// Stable rotation cycles the cast across successive transitions — and
    /// each role's consequence is observable: HERO sees the stage through,
    /// VILLAIN diverts with the capped delay, KEEPER's hold trigger secures
    /// the hold, ANOMALY leaves its odd detail. All four differ from the
    /// no-actor control (empty ring, identical progress).
    #[test]
    fn stable_rotation_cycles_the_cast_across_transitions() {
        let mut w = World::new("CYBER", 1337, 0, 1_000);
        make_cast_available(&mut w);
        // 1) Foundation boundary — HERO (rotation 0).
        place_one_unit_before_boundary(&mut w, 1440);
        w.step();
        // 2) VILLAIN on duty — drain its delay window first, then the Frame
        //    boundary.
        w.living.work_rotation = 1;
        place_one_unit_before_boundary(&mut w, 3600);
        w.step(); // DIVERTED_SHIPMENT arms the delay.
        for _ in 0..LANDMARK_DIVERSION_DELAY_TICKS {
            w.step(); // bounded window drains.
        }
        // 3) Cycle-complete (Hold trigger) — KEEPER (rotation 2 after the
        //    first two outcomes).
        place_one_unit_before_boundary(&mut w, 5760);
        w.step();
        // 4) Renewal — ANOMALY (rotation 3).
        place_at_hold_end(&mut w);
        w.step();

        let lm = w.living.landmark.as_ref().unwrap();
        let actions: Vec<_> = lm
            .recent_outcomes
            .iter()
            .map(|o| (o.archetype.clone(), o.action))
            .collect();
        assert_eq!(
            actions,
            vec![
                ("HERO".to_string(), landmark::OutcomeAction::StageComplete),
                ("VILLAIN".to_string(), landmark::OutcomeAction::DivertedShipment),
                ("KEEPER".to_string(), landmark::OutcomeAction::SecuredHold),
                ("ANOMALY".to_string(), landmark::OutcomeAction::OddDetail),
            ],
            "the stable rotation gives every role its turn, in cast order"
        );
        // Every outcome names an actual server resident (never a fabricated
        // actor, never a client-cast name assumption).
        for o in &lm.recent_outcomes {
            let r = &w.living.residents[o.resident_id as usize];
            assert_eq!(r.name, o.resident_name);
            assert_eq!(r.archetype, o.archetype);
        }
        // The ring is bounded and full at the cap.
        assert_eq!(lm.recent_outcomes.len(), landmark::OUTCOME_RING);
        // Progress ran on regardless (the reducer owns it): cycle 2 after
        // the renewal.
        assert_eq!(lm.cycle, 2);
        assert_eq!(lm.revision, 6);
    }
}