//! Headless in-cluster world simulation (worm#65).
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{brains, landmark, world_journal};

/// Checkpoint schema version. Bump on any incompatible state-shape change;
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

// Simulation constants — the headless world runs the client's TURBO cadence

pub const TICK_MS: u64 = 52;
pub const MAX_CATCHUP_TICKS: u64 = 1152;
/// Downtime (wall clock) below which a checkpoint reload re-anchors silently.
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

// Deterministic PRNG — xorshift64*, state persisted in the checkpoint so food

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

// Stuck guard — port of ui/src/stuck-guard.js (worm#45). The client keeps a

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

// Living World bridge (worm#111)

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
    #[serde(default)]
    pub front_cooldown_until: u64,
    /// NPC World Journal cache (worm#112): the once-per-world-day entry ring
    #[serde(default)]
    pub journal: world_journal::JournalState,
    /// Bounded landmark project (worm#174, epic H leaf 2): the H1 landmark
    #[serde(default)]
    pub landmark: Option<landmark::LandmarkState>,
    /// Stable work rotation (worm#176, epic H leaf 4): how many landmark
    #[serde(default)]
    pub work_rotation: u64,
    /// Ticks left in a capped VILLAIN diversion delay (worm#176): while
    #[serde(default)]
    pub landmark_delay_ticks: u64,
    /// Cycle at which the last VILLAIN shipment diversion landed (worm#176):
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
const LANDMARK_DIVERSION_DELAY_TICKS: u64 = 4;

/// The ANOMALY's odd harmless details (worm#176): site-local scenery
const ODD_DETAILS: [&str; 4] = [
    "left a bolt facing the wrong way, and it looks right that way",
    "painted one brick the color of tomorrow",
    "hung a doorknob on the outside, for the view",
    "angled a shadow to point at something not there yet",
];

/// Whether a resident can be assigned site work (worm#176). Sheltered
fn resident_available(r: &Resident) -> bool {
    !r.sheltered && matches!(r.state.as_str(), "IDLE" | "WANDER")
}

/// Stable rotation (worm#176): scan the cast forward from `start` (bounded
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
    pub wall_ms: u64,
    /// Registry bookkeeping (eviction), runtime only.
    #[serde(skip)]
    pub last_seen_ms: u64,
    /// Landmark changed since the last checkpoint serialization (worm#174),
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
        if let Some(trigger) = trigger {
            if let Some(change) = transition.as_ref() {
                self.record_landmark_outcome(trigger, change);
            }
        }
        transition
    }

    /// worm#274: force a weather front right now (debug/harness seam). This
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
    fn landmark_wire(&self) -> serde_json::Value {
        let Some(lm) = &self.living.landmark else {
            return serde_json::Value::Null;
        };
        let profile = landmark::landmark_profile_for(&self.theme);
        let stage = profile.as_ref().and_then(|p| p.stages.get(lm.stage));
        // worm#177: consolidated "current impact" view — the affected bay,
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
            "dedication_marked": lm.dedication_marked,
            // worm#187 (K2) VOLCANO: the one previous cooled shelf retained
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
            // worm#293: the most recent rolled (non-final) stage completion
            // — additive (null before the first roll; parity: the state's
            // serde-default), so clients can observe the completion instant
            // the same-call stage roll hides.
            "last_stage_complete": lm.last_stage_complete.as_ref().map(|c| json!({
                "stage": c.stage,
                "cycle": c.cycle,
            })),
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
#[path = "world_sim_tests.rs"]
mod tests;
