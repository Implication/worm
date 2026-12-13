//! Bounded landmark clock (worm#172, epic H leaf 1) — pure half.
//!
//! One durable construction project per `(theme, seed)`: a landmark that is
//! always working on *something* finite — stable site, cycle, stage,
//! within-stage work against target, a revision counter, bounded hold and
//! repair, and one durable repair scar carried into the next cycle. This
//! module is the whole v1 contract: pure `std` state + reducer, unit-tested
//! on the host. H2 (worm#174) wired it into the world: the Living World
//! state checkpoints it in the existing world JSON and serves it as the
//! bounded `living.landmark` snapshot block; H3 (worm#175) reads it
//! read-only. Downstream tasks use *these* names and rates, not another
//! clock. Activation is the theme-policy seam [`landmark_profile_for`]:
//! CYBER is the first (and so far only) activated profile; every other
//! theme returns `None` (absent landmark) until its profile lands.
//!
//! # Units and valid ranges
//!
//! - All durations are integer **milliseconds**; all work is integer **work
//!   units**. Base rate: 1 unit per `WORK_DEN` ms (integer only, no floats).
//! - `version == LANDMARK_VERSION`, `cycle >= 1`, `stage < stages.len()`,
//!   `0 <= stage_work <= stages[stage].target_work`; every stage target is a
//!   positive multiple of `piece_work` (validated at `genesis`).
//! - `pieces` and `revision` are monotonic — irreversible completed work.
//!   Hold/repair phases are transient and never decrement them.
//! - `hold_elapsed_ms <= hold_ms` (meaningful while `Phase::Holding`).
//! - `RepairState.work <= repair_work` (`Some` exactly while `Repairing`).
//! - Internal (not part of the downstream contract): `work_remainder`
//!   `< WORK_DEN`, `anchor_ms` counts only processed elapsed (capped excess
//!   is discarded), and the applied-front ring holds `<= FRONT_ID_RING` ids.
//!
//! # Reducer contract
//!
//! - [`advance`] takes **nonnegative server elapsed time** (the caller owns
//!   the wall anchor; the reducer never reads a clock) and advances base
//!   work once per call with an integer-remainder carry. The carry makes
//!   work delivery associative: one large advance and many small advances
//!   with identical total elapsed and identical front coverage deliver
//!   identical state (segment proof in the [`advance`] docs).
//! - Long gaps are capped at one cycle including its quiet hold
//!   ([`LandmarkProfile::max_gap_ms`]); excess elapsed is discarded (bounded
//!   world, like `world_sim`'s catch-up clamp) and the completed core is
//!   preserved on renewal.
//! - Weather fronts are **explicit simulated input only** — the reducer
//!   never infers weather from time. A peak front (STORM/HURRICANE) arriving
//!   while actively working triggers one bounded repair that ends in a
//!   durable scar. Front ids already applied (bounded ring) never reapply,
//!   so a repeated front id cannot duplicate damage and a long storm cannot
//!   strand progress (repair is bounded; work resumes).
//! - No RNG draws, no system time, no floats. Identical inputs produce
//!   byte-identical state (serde round-trip stable).
//!
//! # Outcomes (worm#176, epic H leaf 4)
//!
//! The world wiring records **who changed the project and what they
//! actually did** against real project transitions: one bounded
//! [`Outcome`] per revision bump, carried in the tiny [`OUTCOME_RING`]-sized
//! `recent_outcomes` ring ([`record_outcome`]). The reducer stays pure —
//! outcomes never gate work, phases or the irreversible counters, and an
//! absent or ineligible cast simply records nothing (ordinary progress).
//! The ring is additive `serde(default)`: pre-#176 blocks parse empty and
//! [`LANDMARK_VERSION`] stays 1.
//!
//! # CYBER pacing (v1 profile — targets from worm#172, measured in tests)
//!
//! | Cadence                        | Target      | CYBER v1            |
//! |--------------------------------|-------------|---------------------|
//! | Crew activity (visual only)    | every 10–20 s | 15 s beat         |
//! | One durable piece              | every 2–4 min | every 3 min       |
//! | Major change (revision bump)   | within 30 min | gaps ≤ 15 min     |
//! | Quiet occupied hold            | long        | 15 min              |
//!
//! Early/mid/done vectors at base rate with no fronts (measured by
//! `early_mid_done_vectors` below; elapsed is cumulative):
//!
//! | t (ms)     | phase    | cycle | stage   | stage_work | pieces | revision | last change      |
//! |------------|----------|-------|---------|------------|--------|----------|------------------|
//! | 90 000     | Working  | 1     | FOUNDATION | 360    | 0      | 0        | —                |
//! | 180 000    | Working  | 1     | FOUNDATION | 720    | 1      | 0        | —                |
//! | 360 000    | Working  | 1     | FRAME      | 0      | 2      | 1        | chg:1:1:stage    |
//! | 900 000    | Working  | 1     | FITOUT     | 0      | 5      | 2        | chg:1:2:stage    |
//! | 1 440 000  | Holding  | 1     | FITOUT     | 2160   | 8      | 3        | chg:1:3:stage    |
//! | 1 800 000  | Holding  | 1     | FITOUT     | 2160   | 8      | 3        | (hold 6 min in)  |
//! | 2 340 000  | Working  | 2     | FOUNDATION | 0      | 8      | 4        | chg:2:4:renewal  |
//!
//! A peak front instead of quiet air diverts elapsed into the bounded 90 s
//! repair first; the scar id (`scar:<cycle>:<revision>`) and change id
//! (`chg:<cycle>:<revision>:<kind>`) are deterministic from state, so ids
//! are stable across checkpoint round-trips.
use serde::{Deserialize, Serialize};

/// Checkpoint schema version for the landmark block (H2 will persist this).
/// Bump on any incompatible state-shape change.
pub const LANDMARK_VERSION: u8 = 1;

/// Base work rate denominator: 1 work unit per `WORK_DEN` ms. The numerator
/// is fixed at 1 in v1 so segment delivery lands exactly on stage targets
/// (a different numerator would need overshoot handling in `advance`).
pub const WORK_DEN: u64 = 250;

/// Bounded ring of recently applied front ids (identity dedupe). 8 covers
/// the world sim's front succession (one front at a time, ~11–25 s each)
/// while keeping the serialized state O(1).
pub const FRONT_ID_RING: usize = 8;

/// Bound on the recent-outcomes ring (worm#176): the tiny, O(1)-serialized
/// history of who changed the project and what they actually did. Older
/// outcomes are evicted as new ones land — the ring is a window, never an
/// unbounded log (the feed keeps ordinary history; this never evicts it).
pub const OUTCOME_RING: usize = 4;

// ---------------------------------------------------------------------------
// Weather fronts — explicit simulated input
// ---------------------------------------------------------------------------

/// Weather kinds mirrored from the world sim's `FRONT_WEATHER` pool so the
/// wiring can hand fronts over without translation. Wire form is the
/// SCREAMING case used by `world_sim`/`world_journal`. (worm#174: the pool
/// has nine entries — SNOWSTORM joined at wiring time as an additive,
/// serde-stable variant; no pre-#174 blob can contain it.)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum FrontWeather {
    Rain,
    Snow,
    Snowstorm,
    Storm,
    Hurricane,
    Petals,
    Ashfall,
    Wetfog,
    Lavarain,
}

impl FrontWeather {
    /// Peak weather chips structures in `world_sim` (`is_peak_weather`:
    /// STORM/HURRICANE/SNOWSTORM); v1's only front modifier is the peak
    /// damage trigger.
    pub fn is_peak(self) -> bool {
        matches!(self, FrontWeather::Storm | FrontWeather::Hurricane | FrontWeather::Snowstorm)
    }
}

/// One known simulated front overlap handed to the reducer by the world
/// owner. The reducer never invents fronts; `id` is the stable identity of
/// the front instance (repeated ids never reapply — see [`FRONT_ID_RING`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FrontSignal {
    pub id: u64,
    pub weather: FrontWeather,
}

// ---------------------------------------------------------------------------
// Profile — all rates live here (one profile per theme)
// ---------------------------------------------------------------------------

/// One construction stage: a work target that is a positive multiple of
/// `piece_work` (enforced at `genesis`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StageSpec {
    /// Stable stage name (wire/display form).
    pub name: &'static str,
    pub target_work: u64,
}

/// The pacing profile: every rate for a theme in one place. Not persisted —
/// it is code-owned config re-derived from the theme name (H2 validates the
/// name against the checkpoint).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LandmarkProfile {
    pub name: &'static str,
    /// Early → mid → done stages of one cycle.
    pub stages: &'static [StageSpec],
    /// Work units per durable piece (one piece = one visible installation).
    pub piece_work: u64,
    /// Bounded quiet hold after a finished cycle (the "occupied hold").
    pub hold_ms: u64,
    /// Bounded repair work target (peak-front damage → repair → scar).
    pub repair_work: u64,
    /// Visual crew-activity beat (10–20 s target band). Derived only —
    /// never gates work, FPS, worm ticks or poll counts.
    pub crew_activity_ms: u64,
}

impl LandmarkProfile {
    /// Elapsed time (ms) to deliver one full cycle of base work.
    pub fn cycle_work_ms(&self) -> u64 {
        self.stages
            .iter()
            .map(|s| s.target_work)
            .sum::<u64>()
            .saturating_mul(WORK_DEN)
    }

    /// Cap for one advance: one full cycle including its quiet hold. A gap
    /// longer than this is discarded beyond the cap (bounded world), so a
    /// night away renews at most one cycle.
    pub fn max_gap_ms(&self) -> u64 {
        self.cycle_work_ms().saturating_add(self.hold_ms)
    }
}

/// CYBER v1 profile (worm#172 pacing targets):
///
/// - piece = 720 units = 3 min (2–4 min band),
/// - FOUNDATION 2 pieces / FRAME 3 / FITOUT 3 → cycle = 8 pieces = 24 min
///   (major change within the half-hour target),
/// - hold = 15 min (long occupied hold),
/// - repair = 360 units = 90 s (bounded),
/// - crew beat = 15 s (10–20 s band, visual only),
/// - max gap = 24 min + 15 min = 39 min (one cycle incl. hold).
pub const fn cyber_profile() -> LandmarkProfile {
    LandmarkProfile {
        name: "CYBER",
        stages: &[
            StageSpec {
                name: "FOUNDATION",
                target_work: 1440,
            },
            StageSpec {
                name: "FRAME",
                target_work: 2160,
            },
            StageSpec {
                name: "FITOUT",
                target_work: 2160,
            },
        ],
        piece_work: 720,
        hold_ms: 900_000,
        repair_work: 360,
        crew_activity_ms: 15_000,
    }
}

/// Theme-policy seam (worm#174, epic H rollout): which themes have an
/// activated landmark profile. CYBER is the first leaf; the other profiles
/// (GARDEN, VOLCANO, …) slot in here as their leaves land — everything else
/// returns `None`, which the world wiring renders as an absent (`null`)
/// `living.landmark`. The profile name must stay in sync with the theme
/// name: `World::from_checkpoint` validates a loaded block against this
/// seam and drops a mismatch (non-destructive regenesis next tick).
pub fn landmark_profile_for(theme: &str) -> Option<LandmarkProfile> {
    match theme {
        "CYBER" => Some(cyber_profile()),
        // Seam for the remaining epic-H profiles — deliberately empty.
        _ => None,
    }
}

/// Front translation seam (worm#174): the world sim's wire weather string
/// → [`FrontWeather`], with the front instance's stable id. The world's
/// front pool (`FRONT_WEATHER`) is exactly mirrored here (9/9), so no
/// production front is dropped; an unmappable string yields `None` (no
/// signal — fail-safe; the closed pool means this never fires in
/// production). `id` is the front instance identity (the world hands over
/// the front's director-clock `starts_at`, unique because only one front
/// runs at a time) — repeated ids never reapply damage (FRONT_ID_RING).
pub fn front_signal_of(weather: &str, id: u64) -> Option<FrontSignal> {
    let w = match weather {
        "RAIN" => FrontWeather::Rain,
        "SNOW" => FrontWeather::Snow,
        "SNOWSTORM" => FrontWeather::Snowstorm,
        "STORM" => FrontWeather::Storm,
        "HURRICANE" => FrontWeather::Hurricane,
        "PETALS" => FrontWeather::Petals,
        "ASHFALL" => FrontWeather::Ashfall,
        "WETFOG" => FrontWeather::Wetfog,
        "LAVARAIN" => FrontWeather::Lavarain,
        _ => return None,
    };
    Some(FrontSignal { id, weather: w })
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/// Stable site identity: the `(theme, seed)` pair is the authoritative
/// project key; `site_id` is its deterministic slug for downstream naming.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Site {
    pub theme: String,
    pub seed: i32,
    pub site_id: String,
}

/// Deterministic site slug for a `(theme, seed)` project.
pub fn site_id(theme: &str, seed: i32) -> String {
    format!("{}:{}", theme.to_lowercase(), seed)
}

/// Transient work phase. Hold/repair are separated from irreversible
/// completed work (`pieces`, `revision`, `last_scar`): phases never
/// decrement the counters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Phase {
    /// Actively accruing stage work.
    Working,
    /// Bounded repair after peak-front damage; elapsed feeds the repair.
    Repairing,
    /// Quiet finished interval; elapsed feeds the hold countdown.
    Holding,
}

/// The one durable repair scar carried into later cycles (latest wins;
/// `revision` makes the id unique and stable).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Scar {
    /// `scar:<cycle>:<revision>` — deterministic, checkpoint-stable.
    pub id: String,
    pub weather: FrontWeather,
    pub cycle: u64,
    pub revision: u64,
}

/// Major visible change (stage completion, repair, renewal).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ChangeKind {
    Stage,
    Repair,
    Renewal,
}

impl ChangeKind {
    fn slug(self) -> &'static str {
        match self {
            ChangeKind::Stage => "stage",
            ChangeKind::Repair => "repair",
            ChangeKind::Renewal => "renewal",
        }
    }
}

/// The last major change (stable id, checkpoint-stable).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    /// `chg:<cycle>:<revision>:<kind>` — deterministic, checkpoint-stable.
    pub id: String,
    pub kind: ChangeKind,
    pub cycle: u64,
    pub revision: u64,
}

/// Theme-facing action keys (worm#176): what the on-duty resident actually
/// did at a project transition. Wire form is SCREAMING_SNAKE; themes and the
/// feed lane map these to display text — the server never renders them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OutcomeAction {
    /// The occupied hold was secured (cycle complete → quiet hold).
    SecuredHold,
    /// The bounded storm repair was completed (scar provenance stays on the
    /// scar — a repair is never attributed to a villain).
    CompletedRepair,
    /// A stage target was met and its work installed.
    StageComplete,
    /// The site renewed for a new cycle.
    RenewedSite,
    /// One decorative shipment was diverted (capped delay; at most one per
    /// cycle — never during a storm repair).
    DivertedShipment,
    /// An odd, harmless detail was left at the site (ANOMALY's signature;
    /// scenery only, never terrain).
    OddDetail,
}

/// One bounded assignment/outcome recorded against a project transition
/// (worm#176): who changed the project (actual server resident identity —
/// client cast names are never assumed to match) and what they did (the
/// theme-facing action key + a site-local detail). Recorded by the world
/// wiring at a real transition; never fabricated for elapsed catch-up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Outcome {
    /// `out:<cycle>:<revision>` — deterministic, checkpoint-stable, unique
    /// per transition (one outcome per revision bump).
    pub id: String,
    /// Theme-facing action key.
    pub action: OutcomeAction,
    /// Site-local, harmless detail (e.g. the ANOMALY's oddity). Never
    /// terrain, never a wander-path or RNG input.
    pub detail: String,
    /// Server cast identity (the witness cast, not the client's themed one).
    pub resident_id: u8,
    pub resident_name: String,
    /// HERO | VILLAIN | KEEPER | ANOMALY (server cast).
    pub archetype: String,
    /// The transition's stable change id (`chg:<cycle>:<revision>:<kind>`).
    pub change_id: String,
    pub cycle: u64,
    pub revision: u64,
    /// Processed elapsed (`anchor_ms`) at record time — the deterministic
    /// stamp: no wall clock, no tick counter, stable across reloads.
    pub at_ms: u64,
    /// Capped delay (ms) this outcome imposed on the site — nonzero only
    /// for [`OutcomeAction::DivertedShipment`]. Bounded by the wiring's
    /// diversion cap; progress always resumes (no repeated-delay deadlock).
    pub delay_ms: u64,
}

/// Bounded repair progress (`work <= profile.repair_work`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairState {
    pub work: u64,
    /// Weather that caused this repair (scar provenance).
    pub weather: FrontWeather,
}

/// One landmark project's full state. Serialize-stable and O(1)-sized: no
/// unbounded collections (only the fixed front-id ring and the bounded
/// outcomes ring), so the serialized form stays bounded across arbitrarily
/// many cycles.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LandmarkState {
    pub version: u8,
    /// Profile name the state was created with (H2 validates on load).
    pub profile: String,
    pub site: Site,
    pub phase: Phase,
    /// 1-based cycle counter.
    pub cycle: u64,
    /// Index into `profile.stages` (early → mid → done).
    pub stage: usize,
    /// Work units accrued in the current stage (`<= target_work`).
    pub stage_work: u64,
    /// Durable pieces installed across all cycles — irreversible, monotonic.
    pub pieces: u64,
    /// Major-change counter — irreversible, monotonic.
    pub revision: u64,
    /// Elapsed ms counted toward the current hold (`<= hold_ms`).
    pub hold_elapsed_ms: u64,
    /// Bounded repair progress (`Some` exactly while `Repairing`).
    pub repair: Option<RepairState>,
    /// The one durable scar (latest; retained across renewals).
    pub last_scar: Option<Scar>,
    /// The last major change (None only before the first event).
    pub last_change: Option<Change>,
    /// Tiny bounded recent-outcomes ring (worm#176): the latest
    /// ≤ [`OUTCOME_RING`] assignment/outcomes recorded against project
    /// transitions, oldest first. Additive `serde(default)` — pre-#176
    /// blocks parse with an empty ring, so [`LANDMARK_VERSION`] stays 1.
    #[serde(default)]
    pub recent_outcomes: Vec<Outcome>,

    // -- internal: elapsed anchor, work remainder, applied-front identity --
    /// Total ms actually processed (capped excess discarded). Drives the
    /// crew-beat derivation only; the caller's wall anchor stays external.
    anchor_ms: u64,
    /// Integer-remainder carry for base work (`< WORK_DEN`).
    work_remainder: u64,
    /// Recently applied front ids (ring, `<= FRONT_ID_RING`).
    applied_fronts: Vec<u64>,
}

/// Deterministic crew-activity beat index from processed elapsed (visual
/// cadence only — never gates work). Downstream samples this instead of
/// running another clock.
pub fn crew_activity_index(state: &LandmarkState, profile: &LandmarkProfile) -> u64 {
    state.anchor_ms / profile.crew_activity_ms
}

/// Create the v1 project for a `(theme, seed)`. Panics (constructor-time
/// contract check) on a malformed profile: stage targets must be positive
/// multiples of `piece_work`.
pub fn genesis(profile: &LandmarkProfile, theme: &str, seed: i32) -> LandmarkState {
    assert!(profile.piece_work > 0, "piece_work must be positive");
    assert!(profile.hold_ms > 0, "hold_ms must be positive");
    assert!(profile.repair_work > 0, "repair_work must be positive");
    assert!(
        profile.crew_activity_ms > 0,
        "crew_activity_ms must be positive"
    );
    assert!(
        !profile.stages.is_empty(),
        "profile needs at least one stage"
    );
    for s in profile.stages {
        assert!(
            s.target_work > 0 && s.target_work % profile.piece_work == 0,
            "stage {} target_work must be a positive multiple of piece_work",
            s.name
        );
    }
    LandmarkState {
        version: LANDMARK_VERSION,
        profile: profile.name.to_string(),
        site: Site {
            theme: theme.to_string(),
            seed,
            site_id: site_id(theme, seed),
        },
        phase: Phase::Working,
        cycle: 1,
        stage: 0,
        stage_work: 0,
        pieces: 0,
        revision: 0,
        hold_elapsed_ms: 0,
        repair: None,
        last_scar: None,
        last_change: None,
        recent_outcomes: Vec::new(),
        anchor_ms: 0,
        work_remainder: 0,
        applied_fronts: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/// Advance one landmark project by `elapsed_ms` of nonnegative server
/// elapsed time, applying at most one known simulated front overlap.
///
/// Work delivery is chunk-invariant: each segment converts `take + carry`
/// ms into `work = (take + carry) / WORK_DEN` units and threads the integer
/// remainder forward. For two segments this gives
/// `floor((t1 + c0) / D) + floor((t2 + (t1 + c0) mod D) / D) =
/// floor(((t1 + t2) + c0) / D)` — so any chunking of the same total elapsed
/// (below the cap) delivers identical work, and with identical front
/// coverage the full state is identical. Phase boundaries consume elapsed
/// exactly (no tick interval is ever charged twice) and never touch the
/// irreversible counters.
///
/// Elapsed beyond `profile.max_gap_ms()` is discarded (one cycle incl. hold
/// per advance — the "night away" bound). Elapsed 0 is a strict no-op
/// (same-timestamp replays cannot duplicate work); backwards wall time is
/// the caller's problem and shows up here as 0, then recovers normally.
pub fn advance(
    state: &LandmarkState,
    profile: &LandmarkProfile,
    elapsed_ms: u64,
    front: Option<FrontSignal>,
) -> LandmarkState {
    debug_assert_eq!(
        state.profile, profile.name,
        "state/profile mismatch: state was created with {:?}",
        state.profile
    );
    debug_assert_eq!(
        state.version, LANDMARK_VERSION,
        "unsupported landmark version"
    );

    let mut s = state.clone();
    // Cap the gap: one cycle incl. hold. Excess is discarded (bounded).
    let gap = elapsed_ms.min(profile.max_gap_ms());
    if gap == 0 {
        return s; // same timestamp twice / backwards-time replay: strict no-op
    }
    s.anchor_ms = s.anchor_ms.saturating_add(gap);

    // Front modifiers: explicit simulated overlap only, idempotent per
    // front id. Applied before base work for this window — the interval is
    // charged once, to whichever phase consumes it.
    if let Some(f) = front {
        if !s.applied_fronts.contains(&f.id) {
            // Peak fronts damage active work; the quiet hold is not
            // interrupted and an in-flight repair does not stack.
            if f.weather.is_peak() && s.phase == Phase::Working {
                s.phase = Phase::Repairing;
                s.repair = Some(RepairState {
                    work: 0,
                    weather: f.weather,
                });
            }
            s.applied_fronts.push(f.id);
            if s.applied_fronts.len() > FRONT_ID_RING {
                s.applied_fronts.remove(0);
            }
        }
    }

    let mut ms = gap;
    while ms > 0 {
        match s.phase {
            Phase::Working => {
                let target = profile.stages[s.stage].target_work;
                let remaining = target - s.stage_work;
                // ms needed to deliver `remaining` units with the carry.
                let need = remaining.saturating_mul(WORK_DEN) - s.work_remainder;
                let take = need.min(ms);
                let n = take + s.work_remainder;
                let work = n / WORK_DEN;
                s.work_remainder = n % WORK_DEN;
                let before = s.stage_work / profile.piece_work;
                s.stage_work += work;
                s.pieces += s.stage_work / profile.piece_work - before;
                ms -= take;
                if s.stage_work >= target {
                    s.bump(ChangeKind::Stage);
                    if s.stage + 1 < profile.stages.len() {
                        s.stage += 1;
                        s.stage_work = 0;
                    } else {
                        // Cycle done: quiet occupied hold. stage_work stays
                        // at target (documents "completed") until renewal.
                        s.phase = Phase::Holding;
                    }
                }
            }
            Phase::Repairing => {
                let repair = s.repair.as_ref().expect("repairing without repair state");
                let remaining = profile.repair_work - repair.work;
                let need = remaining.saturating_mul(WORK_DEN) - s.work_remainder;
                let take = need.min(ms);
                let n = take + s.work_remainder;
                let work = n / WORK_DEN;
                s.work_remainder = n % WORK_DEN;
                s.repair = Some(RepairState {
                    work: repair.work + work,
                    weather: repair.weather,
                });
                ms -= take;
                if s.repair.as_ref().expect("repair vanished").work >= profile.repair_work {
                    let weather = s.repair.as_ref().expect("repair vanished").weather;
                    // Repair complete: the durable scar + a major change.
                    // In-flight stage work is untouched (separation of
                    // transient repair from irreversible completed work).
                    s.bump(ChangeKind::Repair);
                    s.last_scar = Some(Scar {
                        id: format!("scar:{}:{}", s.cycle, s.revision),
                        weather,
                        cycle: s.cycle,
                        revision: s.revision,
                    });
                    s.repair = None;
                    s.phase = Phase::Working;
                }
            }
            Phase::Holding => {
                let need = profile.hold_ms - s.hold_elapsed_ms;
                let take = need.min(ms);
                s.hold_elapsed_ms += take;
                ms -= take;
                if s.hold_elapsed_ms >= profile.hold_ms {
                    // Renewal: new cycle on the same site. The completed
                    // core (pieces, revision, scar) is preserved.
                    s.cycle += 1;
                    s.stage = 0;
                    s.stage_work = 0;
                    s.hold_elapsed_ms = 0;
                    s.bump(ChangeKind::Renewal);
                    s.phase = Phase::Working;
                }
            }
        }
    }
    s
}

impl LandmarkState {
    /// One major visible change: revision bump + stable-id change record.
    fn bump(&mut self, kind: ChangeKind) {
        self.revision += 1;
        self.last_change = Some(Change {
            id: format!("chg:{}:{}:{}", self.cycle, self.revision, kind.slug()),
            kind,
            cycle: self.cycle,
            revision: self.revision,
        });
    }
}

/// Record one bounded assignment/outcome against the project (worm#176):
/// append to the recent-outcomes ring, evicting the oldest beyond
/// [`OUTCOME_RING`]. Pure — no RNG, no clock, no wall time; the caller owns
/// the outcome's identity (the transition's stable `change_id` makes ids
/// deterministic and checkpoint-stable). The ring never touches work,
/// phases or the irreversible counters: outcomes are a record of who did
/// what, never a gate on progress.
pub fn record_outcome(state: &LandmarkState, outcome: Outcome) -> LandmarkState {
    let mut s = state.clone();
    s.recent_outcomes.push(outcome);
    if s.recent_outcomes.len() > OUTCOME_RING {
        let excess = s.recent_outcomes.len() - OUTCOME_RING;
        s.recent_outcomes.drain(0..excess);
    }
    s
}

/// Processed elapsed (`anchor_ms`) — the deterministic stamp work outcomes
/// are recorded against (worm#176). Read-only exposure of the internal
/// pacing anchor for the work-record lane; never a wall clock.
pub fn processed_elapsed_ms(state: &LandmarkState) -> u64 {
    state.anchor_ms
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> LandmarkProfile {
        cyber_profile()
    }

    fn genesis() -> LandmarkState {
        super::genesis(&profile(), "CYBER", 1337)
    }

    fn adv(s: &LandmarkState, ms: u64) -> LandmarkState {
        super::advance(s, &profile(), ms, None)
    }

    fn advf(s: &LandmarkState, ms: u64, front: FrontSignal) -> LandmarkState {
        super::advance(s, &profile(), ms, Some(front))
    }

    fn json(s: &LandmarkState) -> String {
        serde_json::to_string(s).unwrap()
    }

    fn peak(id: u64) -> FrontSignal {
        FrontSignal {
            id,
            weather: FrontWeather::Storm,
        }
    }

    // -- genesis / documented contract -------------------------------------

    #[test]
    fn genesis_matches_documented_contract() {
        let s = genesis();
        assert_eq!(s.version, LANDMARK_VERSION);
        assert_eq!(s.profile, "CYBER");
        assert_eq!(s.site.theme, "CYBER");
        assert_eq!(s.site.seed, 1337);
        assert_eq!(s.site.site_id, "cyber:1337");
        assert_eq!(s.phase, Phase::Working);
        assert_eq!(s.cycle, 1);
        assert_eq!(s.stage, 0);
        assert_eq!(s.stage_work, 0);
        assert_eq!(s.pieces, 0);
        assert_eq!(s.revision, 0);
        assert_eq!(s.hold_elapsed_ms, 0);
        assert!(s.repair.is_none());
        assert!(s.last_scar.is_none());
        assert!(s.last_change.is_none());
        assert_eq!(s.anchor_ms, 0);
        assert_eq!(s.work_remainder, 0);
        assert!(s.applied_fronts.is_empty());
        assert!(s.recent_outcomes.is_empty(), "worm#176: ring starts empty");
        // Profile-derived pacing math (documented in the PR):
        // piece 3 min, cycle 24 min, hold 15 min, cap 39 min, beat 15 s.
        let p = profile();
        assert_eq!(p.cycle_work_ms(), 1_440_000);
        assert_eq!(p.max_gap_ms(), 2_340_000);
        assert_eq!(720 * WORK_DEN, 180_000); // one piece = 3 min
    }

    #[test]
    fn genesis_rejects_malformed_profiles() {
        let bad = LandmarkProfile {
            name: "BAD",
            stages: &[StageSpec {
                name: "X",
                target_work: 100, // not a multiple of piece_work
            }],
            piece_work: 720,
            hold_ms: 1000,
            repair_work: 100,
            crew_activity_ms: 1000,
        };
        let res = std::panic::catch_unwind(|| super::genesis(&bad, "X", 1));
        assert!(
            res.is_err(),
            "malformed profile must be rejected at genesis"
        );
    }

    // -- early/mid/done vectors (measured timings) --------------------------

    #[test]
    fn early_mid_done_vectors() {
        let mut s = genesis();
        // 1.5 min — early: mid-Foundation, no piece yet.
        s = adv(&s, 90_000);
        assert_eq!(
            (s.phase, s.stage, s.stage_work, s.pieces, s.revision),
            (Phase::Working, 0, 360, 0, 0)
        );
        // 3 min — first durable piece.
        s = adv(&s, 90_000);
        assert_eq!((s.stage_work, s.pieces), (720, 1));
        // 6 min — Foundation done: revision 1, FRAME, pieces 2.
        s = adv(&s, 180_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 0, 2, 1));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:1:stage");
        // 15 min — Frame done: revision 2, FitOut, pieces 5.
        s = adv(&s, 540_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (2, 0, 5, 2));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:2:stage");
        // 24 min — FitOut done: cycle complete → quiet hold, pieces 8, rev 3.
        s = adv(&s, 540_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage_work, s.pieces, s.revision),
            (Phase::Holding, 1, 2160, 8, 3)
        );
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:3:stage");
        // 30 min — 6 min into the hold.
        s = adv(&s, 360_000);
        assert_eq!((s.phase, s.hold_elapsed_ms), (Phase::Holding, 360_000));
        // 39 min — hold ends → renewal: cycle 2, rev 4, core preserved.
        s = adv(&s, 540_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage, s.stage_work, s.hold_elapsed_ms),
            (Phase::Working, 2, 0, 0, 0)
        );
        assert_eq!((s.pieces, s.revision), (8, 4));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:2:4:renewal");
        // Piece cadence check: 8 pieces over 24 min = one per 3 min (2–4 min band).
        let t = adv(&genesis(), 180_000);
        assert_eq!(t.pieces, 1);
        let t = adv(&t, 180_000);
        assert_eq!(t.pieces, 2); // 6 min
    }

    // -- chunk invariance (one large vs many small) --------------------------

    #[test]
    fn one_large_vs_many_small_advances_agree() {
        // Sub-cap total elapsed: exact equality, carry-active odd number.
        let big = adv(&genesis(), 123_457);
        let mut small = genesis();
        for _ in 0..7 {
            small = adv(&small, 17_636); // 7 × 17_636 = 123_452
        }
        small = adv(&small, 5); // + 5 = 123_457
        assert_eq!(
            json(&big),
            json(&small),
            "large vs chunked delivery must agree"
        );

        // Sub-cap round number spanning stage boundaries and a renewal.
        let total = 2_300_000u64; // < cap (2_340_000)
        let big = adv(&genesis(), total);
        let mut small = genesis();
        let step = 60_000u64;
        let mut left = total;
        while left > 0 {
            let take = step.min(left);
            small = adv(&small, take);
            left -= take;
        }
        assert_eq!(
            json(&big),
            json(&small),
            "chunked delivery across phases must agree"
        );
        // 2_300_000 ms < renewal point (2_340_000): cycle complete, hold in progress.
        assert_eq!(small.phase, Phase::Holding);
        assert_eq!(small.cycle, 1);
    }

    #[test]
    fn large_vs_small_with_identical_front_coverage_agree() {
        // Same peak front id across the whole window, big vs chunked.
        let f = peak(5);
        let big = advf(&genesis(), 600_000, f);
        let mut small = genesis();
        for _ in 0..10 {
            small = advf(&small, 60_000, f); // repeated id: applies once (ring)
        }
        assert_eq!(
            json(&big),
            json(&small),
            "front coverage must not break chunk invariance"
        );
        // The front triggered exactly one bounded repair (rev 1) and the
        // Foundation stage then completed (rev 2) — no duplicate damage.
        assert_eq!(big.revision, 2);
        assert_eq!(big.last_scar.as_ref().unwrap().id, "scar:1:1");
    }

    // -- replay / backwards time / no double charge --------------------------

    #[test]
    fn same_timestamp_twice_is_a_strict_noop() {
        let s1 = adv(&genesis(), 60_000);
        let s2 = adv(&s1, 0);
        let s3 = adv(&s2, 0);
        assert_eq!(json(&s1), json(&s2));
        assert_eq!(json(&s2), json(&s3));
        // Recovery is exact: the zeros did not disturb the carry or anchor.
        let recovered = adv(&s3, 60_000);
        assert_eq!(json(&recovered), json(&adv(&genesis(), 120_000)));
    }

    #[test]
    fn backwards_time_then_recovery() {
        // The reducer takes nonnegative elapsed; a backwards wall clock
        // reaches it as 0 (caller-side clamp). State is untouched, then
        // forward time resumes exactly.
        let s1 = adv(&genesis(), 100_000);
        let s_back = adv(&s1, 0); // "backwards" jump → 0 elapsed
        assert_eq!(json(&s1), json(&s_back));
        let s_rec = adv(&s_back, 100_000);
        assert_eq!(json(&s_rec), json(&adv(&genesis(), 200_000)));
        // A zero-elapsed advance with a front is also a no-op (no overlap
        // window to charge).
        let s_nf = advf(&s_back, 0, peak(9));
        assert_eq!(json(&s1), json(&s_nf));
    }

    #[test]
    fn advance_does_not_mutate_the_input() {
        let s = adv(&genesis(), 60_000);
        let before = json(&s);
        let _ = advf(&s, 60_000, peak(1));
        let _ = adv(&s, 900_000);
        assert_eq!(before, json(&s), "reducer must be a pure function");
    }

    // -- capped gaps (night away) --------------------------------------------

    #[test]
    fn night_away_caps_at_one_cycle_incl_hold() {
        let cap = profile().max_gap_ms();
        let one = adv(&genesis(), cap);
        let many = adv(&genesis(), cap.saturating_mul(100));
        assert_eq!(
            json(&one),
            json(&many),
            "excess beyond the cap is discarded"
        );
        // One capped advance from genesis = exactly one cycle + hold → renewal.
        assert_eq!(
            (one.phase, one.cycle, one.stage, one.pieces, one.revision),
            (Phase::Working, 2, 0, 8, 4)
        );
        // Repeated capped advances compose deterministically (3 cycles).
        let mut s = genesis();
        for _ in 0..3 {
            s = adv(&s, cap.saturating_mul(1_000));
        }
        assert_eq!((s.cycle, s.pieces, s.revision), (4, 24, 12));
    }

    #[test]
    fn night_away_from_mid_cycle_preserves_core() {
        let s = adv(&genesis(), 500_000); // mid-Foundation/early-Fraction
        let before_pieces = s.pieces;
        let after = adv(&s, u64::MAX / 4); // absurd gap → capped
                                           // Bounded: at most one more cycle from here; no stranding, no dupes.
        assert!(
            after.cycle <= 2,
            "cycle bounded after capped gap: {}",
            after.cycle
        );
        assert!(after.pieces >= before_pieces, "pieces never decrease");
        assert!(after.revision >= s.revision, "revision never decreases");
        // Exactness: same starting state + cap == the capped advance.
        assert_eq!(json(&after), json(&adv(&s, profile().max_gap_ms())));
    }

    // -- fronts: idempotence, churn, storms -----------------------------------

    #[test]
    fn repeated_front_id_applies_once() {
        let f = peak(7);
        // First sight: damage → bounded repair consumes the window.
        let s1 = advf(&genesis(), 30_000, f);
        assert_eq!(s1.phase, Phase::Repairing);
        assert_eq!(s1.repair.as_ref().unwrap().work, 120); // 30 s = 120 units
                                                           // Same id again: no re-trigger, repair continues (no duplicate work).
        let s2 = advf(&s1, 30_000, f);
        assert_eq!(s2.phase, Phase::Repairing);
        assert_eq!(s2.repair.as_ref().unwrap().work, 240);
        // Same id, repair finishes this window: scar + exactly one revision.
        let s3 = advf(&s2, 30_000, f);
        assert_eq!(s3.phase, Phase::Working);
        assert_eq!(
            s3.revision, 1,
            "one front id → one repair → one revision bump"
        );
        assert_eq!(s3.last_scar.as_ref().unwrap().id, "scar:1:1");
        assert_eq!(s3.last_change.as_ref().unwrap().id, "chg:1:1:repair");
        assert!(s3.repair.is_none());
    }

    #[test]
    fn front_churn_and_late_repeats_cannot_duplicate_damage() {
        let f1 = peak(1);
        let rain = FrontSignal {
            id: 2,
            weather: FrontWeather::Rain,
        };
        // Damage, complete the repair, then replay old ids (churn A, B, A).
        let s = advf(&genesis(), 10_000, f1);
        let s = adv(&s, 80_000); // repair completes (90 s total) → scar, Working
        assert_eq!(s.phase, Phase::Working);
        assert_eq!(s.revision, 1);
        let s = advf(&s, 10_000, rain); // non-peak: recorded, no modifier
        let s = advf(&s, 10_000, f1); // old peak id again: still in ring → no re-damage
        assert_eq!(
            s.phase,
            Phase::Working,
            "repeated front id must not re-trigger repair"
        );
        assert_eq!(s.revision, 1, "no duplicate revision bump");
        // A genuinely new peak front damages again → scar replaced, rev 2.
        let s2 = advf(&s, 10_000, peak(3));
        assert_eq!(s2.phase, Phase::Repairing);
        let s2 = adv(&s2, 90_000); // finish repair
        assert_eq!(s2.revision, 2);
        assert_eq!(s2.last_scar.as_ref().unwrap().id, "scar:1:2");
        // Ring stays bounded under churn.
        let mut s3 = genesis();
        for id in 100..120 {
            s3 = advf(
                &s3,
                1_000,
                FrontSignal {
                    id,
                    weather: FrontWeather::Rain,
                },
            );
        }
        assert_eq!(s3.applied_fronts.len(), FRONT_ID_RING);
    }

    #[test]
    fn long_storm_is_bounded_and_does_strand_nothing() {
        // One advance with an absurd elapsed + a long-lived storm front.
        let s = advf(&genesis(), u64::MAX / 2, peak(9));
        // Repair (90 s) consumed first, then base work ran to the cap.
        assert_eq!(s.revision, 4); // repair + 3 stage completions
        assert_eq!(s.pieces, 8);
        assert_eq!(s.cycle, 1);
        assert_eq!(s.phase, Phase::Holding);
        assert!(s.hold_elapsed_ms <= profile().hold_ms);
        assert_eq!(s.last_scar.as_ref().unwrap().id, "scar:1:1");
        // Progress resumes on the next window (no stranding).
        let s2 = adv(&s, profile().hold_ms - s.hold_elapsed_ms);
        assert_eq!((s2.phase, s2.cycle), (Phase::Working, 2));
        // A second storm in the new cycle damages again → replaces the scar.
        let s3 = advf(&s2, 30_000, peak(10));
        assert_eq!(s3.phase, Phase::Repairing);
        let s3 = adv(&s3, 60_000); // repair finishes (360 units total)
        assert_eq!(s3.phase, Phase::Working);
        // rev 5 = repair + 3 stage bumps + renewal; this repair → 6.
        assert_eq!(s3.last_scar.as_ref().unwrap().id, "scar:2:6");
    }

    #[test]
    fn repair_freezes_but_never_erases_inflight_work() {
        let s = adv(&genesis(), 100_000); // 400 units into Foundation
        assert_eq!(s.stage_work, 400);
        let s = advf(&s, 90_000, peak(4)); // repair consumes the window
        assert_eq!(s.phase, Phase::Working);
        assert_eq!(s.stage_work, 400, "stage work frozen across repair");
        assert_eq!(s.pieces, 0);
        // Work resumes exactly where it left off (carry intact).
        let s = adv(&s, 80_000); // +320 units → 720 = first piece boundary
        assert_eq!(s.stage_work, 720);
        assert_eq!(s.pieces, 1);
    }

    #[test]
    fn hold_is_not_interrupted_and_repair_does_not_stack() {
        // Run to the hold, then hit it with a peak front.
        let mut s = adv(&genesis(), 1_440_000); // cycle complete → Holding
        assert_eq!(s.phase, Phase::Holding);
        let before = s.revision;
        s = advf(&s, 60_000, peak(11));
        assert_eq!(s.phase, Phase::Holding, "quiet hold is not interrupted");
        assert_eq!(s.revision, before, "no damage during the hold");
        assert!(
            s.applied_fronts.contains(&11),
            "front identity still recorded"
        );
        // Renewal resumes work; the recorded front does not retro-damage.
        s = adv(&s, 840_000);
        assert_eq!((s.phase, s.cycle), (Phase::Working, 2));
        // A new peak front while already repairing does not stack.
        let r = advf(&genesis(), 10_000, peak(12));
        let r = advf(&r, 10_000, peak(13)); // second peak id mid-repair
        assert_eq!(r.phase, Phase::Repairing);
        assert_eq!(r.repair.as_ref().unwrap().work, 80); // still one repair stream
        let r = adv(&r, 80_000); // finish
        assert_eq!(r.phase, Phase::Working);
        assert_eq!(r.revision, 1, "one repair, one bump");
    }

    // -- durable scar + renewal, bounded serialization ------------------------

    #[test]
    fn hold_completion_and_renewal_retain_the_old_scar() {
        // Scar first: storm → repair → scar at cycle 1.
        let mut s = advf(&genesis(), 10_000, peak(21));
        s = adv(&s, 80_000); // repair done → scar:1:1, revision 1
        let scar_id = s.last_scar.as_ref().unwrap().id.clone();
        // Finish the cycle and renew.
        s = adv(&s, 1_430_000); // remaining cycle work (approx — assert below)
                                // Whatever the exact phase, run to a renewal and check the scar survived.
        let mut guard = 0;
        while s.cycle == 1 && guard < 10 {
            s = adv(&s, 300_000);
            guard += 1;
        }
        assert_eq!(s.cycle, 2, "renewal happened");
        assert_eq!(
            s.last_scar.as_ref().unwrap().id,
            scar_id,
            "old scar retained across renewal"
        );
        assert!(
            s.pieces >= 8,
            "completed core preserved: pieces {}",
            s.pieces
        );
    }

    #[test]
    fn many_cycles_keep_serialized_size_bounded() {
        let cap = profile().max_gap_ms();
        let mut s = genesis();
        for _ in 0..50 {
            s = adv(&s, cap);
        }
        assert_eq!((s.cycle, s.pieces, s.revision), (51, 400, 200));
        let blob = json(&s);
        assert!(
            blob.len() < 2048,
            "serialized state must stay O(1), got {} bytes",
            blob.len()
        );
        // Determinism: same sequence → byte-identical state; serde round-trip.
        let mut s2 = genesis();
        for _ in 0..50 {
            s2 = adv(&s2, cap);
        }
        assert_eq!(
            blob,
            json(&s2),
            "no RNG: identical inputs → identical state"
        );
        let back: LandmarkState = serde_json::from_str(&blob).unwrap();
        assert_eq!(back, s, "serde round-trip must be stable");
    }

    // -- crew beat (visual cadence, never work) --------------------------------

    #[test]
    fn crew_beat_cadence_is_15s_and_independent_of_work() {
        let p = profile();
        let mut s = genesis();
        assert_eq!(crew_activity_index(&s, &p), 0);
        for beat in 1..=4 {
            s = adv(&s, 15_000);
            assert_eq!(crew_activity_index(&s, &p), beat, "one beat per 15 s");
        }
        // A capped night-away advances the anchor by at most the cap.
        let s = adv(&s, u64::MAX);
        assert_eq!(
            crew_activity_index(&s, &p),
            (15_000 * 4 + p.max_gap_ms()) / 15_000,
            "beat derives from processed elapsed only"
        );
    }

    // -- worm#174 wiring seams -------------------------------------------------

    #[test]
    fn profile_seam_activates_cyber_only() {
        assert_eq!(landmark_profile_for("CYBER").map(|p| p.name), Some("CYBER"));
        // The seam stays closed for every other theme until its leaf lands.
        for theme in ["GARDEN", "VOLCANO", "MATRIX", "ARCTIC", "DUSK", "christmas", ""] {
            assert!(landmark_profile_for(theme).is_none(), "{theme} must stay absent");
        }
    }

    #[test]
    fn front_signal_seam_mirrors_the_world_pool() {
        // The world's FRONT_WEATHER pool (world_sim.rs) maps 9/9 — no
        // production front is dropped by the translation seam.
        for (wire, expect) in [
            ("RAIN", FrontWeather::Rain),
            ("SNOW", FrontWeather::Snow),
            ("SNOWSTORM", FrontWeather::Snowstorm),
            ("STORM", FrontWeather::Storm),
            ("HURRICANE", FrontWeather::Hurricane),
            ("PETALS", FrontWeather::Petals),
            ("ASHFALL", FrontWeather::Ashfall),
            ("WETFOG", FrontWeather::Wetfog),
            ("LAVARAIN", FrontWeather::Lavarain),
        ] {
            let f = front_signal_of(wire, 7).expect("pool weather must map");
            assert_eq!(f.weather, expect, "{wire}");
            assert_eq!(f.id, 7);
        }
        // Unmappable strings fail safe; SNOWSTORM is peak (major weather,
        // matching the world sim's is_peak_weather).
        assert!(front_signal_of("SUNSHINE", 1).is_none());
        assert!(front_signal_of("SNOWSTORM", 1).unwrap().weather.is_peak());
        // Wire form is stable for checkpoint + snapshot consumers.
        assert_eq!(
            serde_json::to_string(&FrontWeather::Snowstorm).unwrap(),
            "\"SNOWSTORM\""
        );
    }

    // -- worm#176: bounded recent-outcomes ring --------------------------------

    fn outcome(cycle: u64, revision: u64, action: OutcomeAction) -> Outcome {
        Outcome {
            id: format!("out:{cycle}:{revision}"),
            action,
            detail: "deterministic test detail".to_string(),
            resident_id: 1,
            resident_name: "Test Resident".to_string(),
            archetype: "HERO".to_string(),
            change_id: format!("chg:{cycle}:{revision}:stage"),
            cycle,
            revision,
            at_ms: revision * 1_000,
            delay_ms: 0,
        }
    }

    #[test]
    fn outcome_ring_is_bounded_and_evicts_oldest() {
        let mut s = genesis();
        // Fill to exactly the bound, then overflow by two.
        for i in 0..(OUTCOME_RING + 2) as u64 {
            s = record_outcome(&s, outcome(1, i, OutcomeAction::StageComplete));
        }
        assert_eq!(
            s.recent_outcomes.len(),
            OUTCOME_RING,
            "the ring is tiny and bounded — never an unbounded log"
        );
        // Oldest evicted first; the newest outcome is retained last.
        assert_eq!(s.recent_outcomes[0].revision, 2);
        assert_eq!(
            s.recent_outcomes[OUTCOME_RING - 1].revision,
            OUTCOME_RING as u64 + 1
        );
        // Recording never disturbs the reducer's state or counters.
        let g = genesis();
        assert_eq!(s.phase, g.phase);
        assert_eq!(s.pieces, g.pieces);
        assert_eq!(s.revision, g.revision);
        assert_eq!(s.stage_work, g.stage_work);
        assert_eq!(s.last_change, g.last_change);
        assert_eq!(s.anchor_ms, g.anchor_ms);
    }

    #[test]
    fn record_outcome_is_pure_and_input_stays_untouched() {
        let s = adv(&genesis(), 60_000);
        let before = json(&s);
        let _ = record_outcome(&s, outcome(1, 1, OutcomeAction::SecuredHold));
        assert_eq!(before, json(&s), "record_outcome must be a pure function");
    }

    #[test]
    fn outcome_action_wire_form_is_screaming_snake() {
        for (action, wire) in [
            (OutcomeAction::SecuredHold, "\"SECURED_HOLD\""),
            (OutcomeAction::CompletedRepair, "\"COMPLETED_REPAIR\""),
            (OutcomeAction::StageComplete, "\"STAGE_COMPLETE\""),
            (OutcomeAction::RenewedSite, "\"RENEWED_SITE\""),
            (OutcomeAction::DivertedShipment, "\"DIVERTED_SHIPMENT\""),
            (OutcomeAction::OddDetail, "\"ODD_DETAIL\""),
        ] {
            assert_eq!(serde_json::to_string(&action).unwrap(), wire);
            assert_eq!(
                serde_json::from_str::<OutcomeAction>(wire).unwrap(),
                action,
                "round-trip"
            );
        }
    }

    #[test]
    fn outcomes_roundtrip_and_pre_176_blocks_parse_empty() {
        let mut s = genesis();
        for i in 0..3 {
            s = record_outcome(&s, outcome(1, i, OutcomeAction::StageComplete));
        }
        s = record_outcome(&s, outcome(1, 3, OutcomeAction::DivertedShipment));
        // Full round-trip stability (byte-identical, ring included).
        let text = json(&s);
        let back: LandmarkState = serde_json::from_str(&text).unwrap();
        assert_eq!(json(&back), text);
        assert_eq!(
            back.recent_outcomes.len(),
            OUTCOME_RING,
            "ring capped at OUTCOME_RING"
        );

        // A pre-#176 block (no recent_outcomes key) parses with an empty
        // ring — additive serde(default), so LANDMARK_VERSION stays 1.
        let mut blob: serde_json::Value = serde_json::from_str(&text).unwrap();
        blob.as_object_mut().unwrap().remove("recent_outcomes");
        let old: LandmarkState = serde_json::from_value(blob).unwrap();
        assert_eq!(old.version, LANDMARK_VERSION);
        assert!(old.recent_outcomes.is_empty());
        // Everything else survives the missing field.
        let mut kept = old;
        kept.recent_outcomes = back.recent_outcomes.clone();
        assert_eq!(json(&kept), text);
    }
}
