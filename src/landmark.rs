//! Bounded landmark clock (worm#172, epic H leaf 1) — pure half.
use serde::{Deserialize, Serialize};

/// Checkpoint schema version for the landmark block (H2 will persist this).
pub const LANDMARK_VERSION: u8 = 2;

/// Base work rate denominator: 1 work unit per `WORK_DEN` ms at the base
pub const WORK_DEN: u64 = 250;

/// Bounded ring of recently applied front ids (identity dedupe). 8 covers
/// the world sim's front succession (one front at a time, ~11–25 s each)
/// while keeping the serialized state O(1).
pub const FRONT_ID_RING: usize = 8;

/// Bound on the recent-outcomes ring (worm#176): the tiny, O(1)-serialized
pub const OUTCOME_RING: usize = 4;

// ---------------------------------------------------------------------------
// worm#177 (I2) weather-work modifiers — all bounded, all integer
// ---------------------------------------------------------------------------

/// Rate denominator multiplier for a slowed stage: while a slowing front is
pub const SLOW_DEN: u64 = 2;

/// Bounded thaw/clear step (SNOW family) or clean step (ASHFALL/LAVARAIN):
pub const PREP_WORK: u64 = 120;

/// One unfinished panel a HURRICANE front can strip for reinstallation:
pub const PANEL_WORK: u64 = 360;

// worm#274 sparse-material acceleration — an explicit early-cadence band

/// While `pieces < EARLY_BAND_PIECES` the site is *sparse* and work is
pub const EARLY_BAND_PIECES: u64 = 3;

/// Work units delivered per `WORK_DEN * den` ms while the site is sparse
pub const EARLY_RATE_NUM: u64 = 4;

// ---------------------------------------------------------------------------
// Weather fronts — explicit simulated input
// ---------------------------------------------------------------------------

/// Weather kinds mirrored from the world sim's `FRONT_WEATHER` pool so the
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
    pub fn is_peak(self) -> bool {
        matches!(self, FrontWeather::Storm | FrontWeather::Hurricane | FrontWeather::Snowstorm)
    }

    /// worm#177 work item 2 — the bounded prep step a front queues (once per
    pub fn prep_kind(self) -> Option<PrepKind> {
        match self {
            FrontWeather::Snow | FrontWeather::Snowstorm => Some(PrepKind::Thaw),
            FrontWeather::Ashfall | FrontWeather::Lavarain => Some(PrepKind::Clean),
            _ => None,
        }
    }

    /// worm#177 work item 2 — ASHFALL/LAVARAIN shield exposed work: while
    pub fn is_shield(self) -> bool {
        matches!(self, FrontWeather::Ashfall | FrontWeather::Lavarain)
    }

    /// worm#177 work item 2 — the continuous rate modifier: the work
    pub fn rate_den_over(self, stage_name: &str) -> u64 {
        match (self, stage_name) {
            (FrontWeather::Rain, "GLAZING") => SLOW_DEN,
            (FrontWeather::Wetfog, "BRIDGE_LIFT") => SLOW_DEN,
            _ => 1,
        }
    }

    /// worm#177 work item 2 — WETFOG puts lifting on a guide line: the
    /// presentation mode published alongside the (halved) lift rate.
    pub fn guides_lift_over(self, stage_name: &str) -> bool {
        self == FrontWeather::Wetfog && stage_name == "BRIDGE_LIFT"
    }

    /// worm#177 work item 2 — HURRICANE can strip one unfinished panel for
    /// reinstallation (the only stripping front; capped at [`PANEL_WORK`]
    /// and never below the last completed-piece boundary).
    pub fn strips_panel(self) -> bool {
        self == FrontWeather::Hurricane
    }
}

/// The bounded prep step a front queues before stage work resumes
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum PrepKind {
    /// SNOW family: thaw/clear before work (SNOW, SNOWSTORM) — CYBER.
    Thaw,
    /// ASHFALL/LAVARAIN: clean after shielding exposed work — CYBER.
    Clean,
    /// worm#184 (J3) GARDEN: snow *loads* the supports — the bounded
    /// brush-off step charged before joinery resumes (SNOW, SNOWSTORM).
    Load,
}

/// worm#184 (J3): what a front does to work over ONE stage for the
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageEffect {
    /// Work delivery at `num` units per `WORK_DEN * den` ms (`num >= 1`,
    Rate { num: u64, den: u64 },
    /// The stage's work is held for the observed window: the window is
    Hold,
    /// Marks the stage's dedication when ready (worm#184: PETALS over the
    /// GARDEN lantern dedication): the durable `dedication_marked`
    /// celebration, with work proceeding at the base rate. Never a gate.
    MarkDedication,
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
    /// Early → mid → done stages of one cycle. The bounded occupied hold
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
    /// worm#177: the site's stable named work bays — the fixed skyline
    /// envelope. Never renamed, added or removed across cycles; the
    /// renderer (I3/I4) maps these names to worksite anchors.
    pub bays: &'static [&'static str],
    /// worm#177: the home bay of each stage (parallel to `stages`) — the
    /// named bay current work happens in, and the bay a front acts on
    /// ("the affected bay"). Always one of `bays`.
    pub stage_bays: &'static [&'static str],
    /// worm#177: the subset of `bays` that is weather-exposed (unfinished
    /// open work). The sheltered staging bay is never exposed.
    pub exposed_bays: &'static [&'static str],
    /// worm#177: the module renewed in place on each cycle renewal — one
    /// wing or roof module per cycle, deterministic by cycle number, with
    /// the fixed skyline envelope preserved (completed core carried).
    pub renewal_modules: &'static [&'static str],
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

    /// worm#177: the home bay of a stage index (never out of range for a
    /// validated state; falls back to the first bay for a defensive read).
    pub fn bay_of_stage(&self, stage: usize) -> &'static str {
        self.stage_bays.get(stage).copied().unwrap_or(self.bays[0])
    }

    /// worm#177: whether a bay name is weather-exposed open work.
    pub fn is_exposed_bay(&self, bay: &str) -> bool {
        self.exposed_bays.contains(&bay)
    }

    /// worm#177: the bounded prep-step duration in ms (`PREP_WORK * WORK_DEN`).
    pub fn prep_target_ms(&self) -> u64 {
        PREP_WORK.saturating_mul(WORK_DEN)
    }

    // -- worm#184 (J3): profile-owned front policy --------------------------

    /// Whether this profile treats a front as peak (the bounded repair
    /// trigger). CYBER: STORM/HURRICANE/SNOWSTORM (worm#177). GARDEN:
    /// STORM/SNOWSTORM — HURRICANE is neutral there.
    pub fn peak_front(&self, w: FrontWeather) -> bool {
        match self.name {
            "GARDEN" => matches!(w, FrontWeather::Storm | FrontWeather::Snowstorm),
            "CYBER" => w.is_peak(),
            // worm#187 (K2): STORM is the only VOLCANO peak — the storm
            "VOLCANO" => w == FrontWeather::Storm,
            _ => false,
        }
    }

    /// Whether a front strips one unfinished panel for reinstallation.
    /// CYBER: HURRICANE. GARDEN: never (unsupported → neutral).
    pub fn strips_panel_front(&self, w: FrontWeather) -> bool {
        match self.name {
            "CYBER" => w.strips_panel(),
            _ => false,
        }
    }

    /// Whether a front shields exposed work for the whole window.
    /// CYBER: ASHFALL/LAVARAIN. GARDEN: never (unsupported → neutral).
    pub fn shields_front(&self, w: FrontWeather) -> bool {
        match self.name {
            "CYBER" => w.is_shield(),
            _ => false,
        }
    }

    /// The bounded prep step a front queues for this profile (once per
    pub fn prep_for(&self, w: FrontWeather) -> Option<PrepKind> {
        match self.name {
            "GARDEN" => match w {
                FrontWeather::Snow | FrontWeather::Snowstorm => Some(PrepKind::Load),
                _ => None,
            },
            // worm#187 (K2): ASHFALL loads the volcano paths — the bounded
            // LOAD step is charged off before work resumes (no shield;
            // SNOW/SNOWSTORM are outside the roster → neutral).
            "VOLCANO" => match w {
                FrontWeather::Ashfall => Some(PrepKind::Load),
                _ => None,
            },
            "CYBER" => w.prep_kind(),
            _ => None,
        }
    }

    /// What a front does to work over `stage_name` for this profile.
    pub fn stage_effect(&self, w: FrontWeather, stage_name: &str) -> StageEffect {
        match self.name {
            "GARDEN" => match (w, stage_name) {
                (FrontWeather::Rain, "BOUGH") => StageEffect::Rate { num: 2, den: 1 },
                (FrontWeather::Rain, "CRADLE")
                | (FrontWeather::Rain, "STAIR")
                | (FrontWeather::Rain, "CROSSING")
                | (FrontWeather::Rain, "ROOF") => StageEffect::Rate { num: 1, den: 2 },
                (FrontWeather::Wetfog, "CROSSING") => StageEffect::Hold,
                (FrontWeather::Petals, "DEDICATION") => StageEffect::MarkDedication,
                _ => StageEffect::Rate { num: 1, den: 1 },
            },
            "CYBER" => StageEffect::Rate {
                num: 1,
                den: w.rate_den_over(stage_name),
            },
            // worm#187 (K2): RAIN quenches the exposed autumn tongue into
            "VOLCANO" => match (w, stage_name) {
                (FrontWeather::Rain, "AUTUMN_OVERFLOW") => StageEffect::Hold,
                (FrontWeather::Lavarain, "AUTUMN_OVERFLOW") => StageEffect::Rate { num: 2, den: 1 },
                _ => StageEffect::Rate { num: 1, den: 1 },
            },
            _ => StageEffect::Rate { num: 1, den: 1 },
        }
    }

    /// worm#187 (K2): the named bay a peak front's bounded repair works
    pub fn peak_repair_bay(&self, w: FrontWeather) -> Option<&'static str> {
        match self.name {
            "VOLCANO" if w == FrontWeather::Storm => Some("HARBOR"),
            _ => None,
        }
    }

    /// worm#187 (K2): whether the site retains ONE previous cooled shelf
    pub fn retains_shelf(&self) -> bool {
        self.name == "VOLCANO"
    }
}

/// CYBER v1 stage pacing (worm#172 targets, re-cut by worm#177 to the
pub const fn cyber_profile() -> LandmarkProfile {
    LandmarkProfile {
        name: "CYBER",
        stages: &[
            StageSpec {
                name: "FOUNDATION",
                target_work: 1440,
            },
            StageSpec {
                name: "CORES",
                target_work: 1440,
            },
            StageSpec {
                name: "BRIDGE_LIFT",
                target_work: 720,
            },
            StageSpec {
                name: "GLAZING",
                target_work: 1440,
            },
            StageSpec {
                name: "CROWN_TEST",
                target_work: 720,
            },
        ],
        piece_work: 720,
        hold_ms: 900_000,
        repair_work: 360,
        crew_activity_ms: 15_000,
        // Fixed skyline envelope (worm#177): the worksite's named bays,
        bays: &[
            "WORK_DECK",
            "CORE_WEST",
            "CORE_EAST",
            "BRIDGE_SPAN",
            "CROWN",
            "GLAZING",
        ],
        // One home bay per stage (parallel to `stages`): the foundation is
        // poured at the west core pod, the cores rise east, the truss is
        // lifted across the span, the faces are glazed, the crown is tested.
        stage_bays: &["CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "GLAZING", "CROWN"],
        // Everything except the sheltered staging deck is open to weather.
        exposed_bays: &["CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "CROWN", "GLAZING"],
        // One wing or roof module renewed per cycle renewal (deterministic
        // by cycle number); the completed core and the envelope persist.
        renewal_modules: &["WEST_WING", "EAST_WING", "ROOF_CROWN"],
    }
}

/// GARDEN v1 stage pacing (worm#184, epic J leaf 3). The old cedar stays
pub const fn garden_profile() -> LandmarkProfile {
    LandmarkProfile {
        name: "GARDEN",
        stages: &[
            StageSpec {
                name: "BOUGH",
                target_work: 1440,
            },
            StageSpec {
                name: "CRADLE",
                target_work: 720,
            },
            StageSpec {
                name: "STAIR",
                target_work: 720,
            },
            StageSpec {
                name: "CROSSING",
                target_work: 720,
            },
            StageSpec {
                name: "ROOF",
                target_work: 1440,
            },
            StageSpec {
                name: "DEDICATION",
                target_work: 720,
            },
        ],
        piece_work: 720,
        hold_ms: 900_000,
        repair_work: 360,
        crew_activity_ms: 15_000,
        // The site's stable named sockets (worm#184): one per stage — the
        bays: &[
            "SIDE_BOUGH",
            "CRADLE_FORK",
            "LASHED_STAIR",
            "PLANK_CROSSING",
            "COPPER_ROOF",
            "LANTERN_SHRINE",
        ],
        // One home socket per stage (parallel to `stages`): the bough
        stage_bays: &[
            "SIDE_BOUGH",
            "CRADLE_FORK",
            "LASHED_STAIR",
            "PLANK_CROSSING",
            "COPPER_ROOF",
            "LANTERN_SHRINE",
        ],
        // Everything except the sheltered fork and shrine is open to
        // weather (the high crossing is the exposed span).
        exposed_bays: &["SIDE_BOUGH", "LASHED_STAIR", "PLANK_CROSSING", "COPPER_ROOF"],
        // One module renewed per cycle (deterministic by cycle number): a
        // side walk, then a new festival lantern route — never the tree.
        renewal_modules: &["SIDE_WALK", "FESTIVAL_LANTERN_ROUTE"],
    }
}

/// VOLCANO v1 stage pacing (worm#187, epic K leaf 2). The island lives
pub const fn volcano_profile() -> LandmarkProfile {
    LandmarkProfile {
        name: "VOLCANO",
        stages: &[
            StageSpec {
                name: "SPRING_RUNOFF",
                target_work: 1440,
            },
            StageSpec {
                name: "SUMMER_PRESSURE",
                target_work: 1440,
            },
            StageSpec {
                name: "AUTUMN_OVERFLOW",
                target_work: 1440,
            },
            StageSpec {
                name: "WINTER_CRUST",
                target_work: 1440,
            },
        ],
        piece_work: 720,
        hold_ms: 900_000,
        repair_work: 360,
        crew_activity_ms: 15_000,
        // The island's fixed sockets (worm#187): the summit vent (the
        bays: &["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
        // One home socket per stage (parallel to `stages`): runoff washes
        stage_bays: &[
            "SHORE_PATH",
            "SUMMIT_VENT",
            "OVERFLOW_FLANK",
            "OVERFLOW_FLANK",
        ],
        // Everything is open to weather on the island.
        exposed_bays: &["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
        // The small deterministic channel set — the cycle's active tongue
        renewal_modules: &["TONGUE_EAST", "TONGUE_SOUTH", "TONGUE_WEST"],
    }
}

/// Theme-policy seam (worm#174, epic H rollout): which themes have an
pub fn landmark_profile_for(theme: &str) -> Option<LandmarkProfile> {
    match theme {
        "CYBER" => Some(cyber_profile()),
        // worm#184 (epic J leaf 3): the GARDEN profile.
        "GARDEN" => Some(garden_profile()),
        // worm#187 (epic K leaf 2): the VOLCANO profile — four seasons.
        "VOLCANO" => Some(volcano_profile()),
        // Seam for the remaining profiles — deliberately empty until they
        // land.
        _ => None,
    }
}

/// Front translation seam (worm#174): the world sim's wire weather string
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

/// worm#177 work item 1 — the module renewed in place when a cycle renews:
pub fn renewed_module(profile: &LandmarkProfile, cycle: u64) -> &'static str {
    if profile.renewal_modules.is_empty() {
        return "";
    }
    // Cycle 1 is the initial build; the first renewal (entering cycle 2)
    // renews module 0, then cycles through. saturating_sub keeps cycle 1
    // (a defensive read) on module 0.
    let idx = ((cycle.saturating_sub(2)) % profile.renewal_modules.len() as u64) as usize;
    profile.renewal_modules[idx]
}

/// worm#177 — the deterministic repair seam id for a completed repair.
pub fn repair_seam_id(cycle: u64, revision: u64) -> String {
    format!("seam:{}:{}", cycle, revision)
}

/// worm#177: HURRICANE strips one unfinished panel for reinstallation.
fn strip_unfinished_panel(s: &mut LandmarkState, profile: &LandmarkProfile) {
    let piece = profile.piece_work;
    if piece == 0 {
        return;
    }
    // Progress inside the current (unfinished) piece.
    let unfinished = s.stage_work % piece;
    let strip = unfinished.min(PANEL_WORK);
    s.stage_work -= strip;
    // `pieces` is deliberately NOT decremented: the stripped panel was never
    // a completed piece, so the irreversible counter is untouched.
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Scar {
    /// `scar:<cycle>:<revision>` — deterministic, checkpoint-stable.
    pub id: String,
    pub weather: FrontWeather,
    pub cycle: u64,
    pub revision: u64,
    /// worm#177: the named bay the front isolated/damaged (the affected
    /// bay at repair time). Additive serde-default: a pre-#177 blob parses
    /// with an empty bay (it is dropped by the version gate anyway).
    #[serde(default)]
    pub bay: String,
    /// worm#177: `seam:<cycle>:<revision>` — the deterministic repair seam
    /// the brace sits on (checkpoint-stable, recognisable after reload).
    #[serde(default)]
    pub seam: String,
}

/// worm#187 (K2) VOLCANO: the one durable **cooled shelf** retained on
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shelf {
    /// `shelf:<cycle>:<revision>` — deterministic, checkpoint-stable
    /// (the cycle whose channel cooled + the renewal revision).
    pub id: String,
    /// The cooled channel name ([`renewed_module`] of the ending cycle).
    pub channel: String,
    /// The cycle whose channel cooled into this shelf.
    pub cycle: u64,
    /// The renewal revision that set this shelf (monotonic, unique).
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
/// (No longer `Copy` since worm#177 added the affected-bay name.)
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairState {
    pub work: u64,
    /// Weather that caused this repair (scar provenance).
    pub weather: FrontWeather,
    /// worm#177: the named bay this repair isolates/works in (the affected
    /// bay when the front hit). Additive serde-default for parse safety.
    #[serde(default)]
    pub bay: String,
}

/// worm#177: a bounded prep step (thaw/clear for the SNOW family, clean for
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrepState {
    /// Elapsed ms charged to this step so far (`<= prep target ms`).
    pub ms_done: u64,
    /// Which front queued the step (provenance + thaw-vs-clean display).
    pub weather: FrontWeather,
}

/// worm#293: the completion instant of a rolled (non-final) stage — the
/// stage name and the cycle it completed in. The stage roll advances into
/// the next stage inside the SAME `advance` call, so the completion instant
/// itself never appears in a snapshot; this additive record lets clients
/// observe "stage X completed during cycle N" after the fact. Final-stage
/// completions are NOT recorded here: the final stage parks at target
/// (`Phase::Holding`) and its completion is directly observable — and a
/// single large gap can complete the final stage in the same call, which
/// would otherwise clobber the signal this field exists for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StageComplete {
    /// Completed stage name (wire/display form; parity: `StageSpec::name`).
    pub stage: String,
    /// Cycle the completion landed in (1-based; stamped at record time).
    pub cycle: u64,
}

/// One landmark project's full state. Serialize-stable and O(1)-sized: no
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
    /// worm#177: bounded prep step in flight (`Some` while a thaw/clean
    #[serde(default)]
    pub prep: Option<PrepState>,
    /// The one durable scar (latest; retained across renewals).
    pub last_scar: Option<Scar>,
    /// worm#184 (J3) GARDEN: the festival marked this site's lantern
    #[serde(default)]
    pub dedication_marked: bool,
    /// worm#187 (K2) VOLCANO: the one previous cooled shelf retained on
    #[serde(default)]
    pub last_shelf: Option<Shelf>,
    /// The last major change (None only before the first event).
    pub last_change: Option<Change>,
    /// Tiny bounded recent-outcomes ring (worm#176): the latest
    #[serde(default)]
    pub recent_outcomes: Vec<Outcome>,
    /// worm#293: the most recent rolled (non-final) stage completion —
    /// additive serde-default so pre-fix v2 blobs parse as None; the wire
    /// version stays 2 (no checkpoint bump).
    #[serde(default)]
    pub last_stage_complete: Option<StageComplete>,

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
        prep: None,
        last_scar: None,
        dedication_marked: false,
        last_shelf: None,
        last_change: None,
        recent_outcomes: Vec::new(),
        last_stage_complete: None,
        anchor_ms: 0,
        work_remainder: 0,
        applied_fronts: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/// Advance one landmark project by `elapsed_ms` of nonnegative server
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

    // worm#177 front effects — explicit simulated overlap only, idempotent
    let was_working = s.phase == Phase::Working;
    let shielded = front.map_or(false, |f| profile.shields_front(f.weather));
    if let Some(f) = front {
        if !s.applied_fronts.contains(&f.id) {
            if was_working {
                if profile.strips_panel_front(f.weather) {
                    strip_unfinished_panel(&mut s, profile);
                }
                // The prep kind is profile-owned (CYBER: THAW/CLEAN;
                if s.prep.is_none() && profile.prep_for(f.weather).is_some() {
                    s.prep = Some(PrepState {
                        ms_done: 0,
                        weather: f.weather,
                    });
                }
                // Peak fronts damage active work; the quiet hold is not
                if profile.peak_front(f.weather) {
                    s.phase = Phase::Repairing;
                    let bay = profile
                        .peak_repair_bay(f.weather)
                        .unwrap_or(profile.bay_of_stage(s.stage))
                        .to_string();
                    s.repair = Some(RepairState {
                        work: 0,
                        weather: f.weather,
                        bay,
                    });
                }
            }
            // Record the id even when the effect was gated: a repeated id
            // never reapplies (v1 idempotence invariant).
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
                // worm#177: a shield front (profile-gated — CYBER
                if shielded {
                    break;
                }
                // worm#184 (J3): the stage-keyed effect is profile-owned.
                let stage_name = profile.stages[s.stage].name;
                let effect = front
                    .map(|f| profile.stage_effect(f.weather, stage_name))
                    .unwrap_or(StageEffect::Rate { num: 1, den: 1 });
                if effect == StageEffect::Hold {
                    break;
                }
                let rate = match effect {
                    StageEffect::MarkDedication => {
                        s.dedication_marked = true;
                        StageEffect::Rate { num: 1, den: 1 }
                    }
                    other => other,
                };
                // worm#177: a queued prep step (thaw/clean/load) charges as
                // elapsed before stage work resumes — routine overhead: no
                // revision bump, no scar, never stacked.
                if let Some(prep) = &s.prep {
                    let prep_target = profile.prep_target_ms();
                    let prep_remaining = prep_target.saturating_sub(prep.ms_done);
                    let take_prep = prep_remaining.min(ms);
                    s.prep.as_mut().expect("prep checked above").ms_done += take_prep;
                    ms -= take_prep;
                    if s.prep.as_ref().expect("prep checked above").ms_done >= prep_target {
                        s.prep = None; // step complete
                    }
                    if ms == 0 {
                        continue; // window fully consumed by the prep step
                    }
                }
                // Stage work at the profile's rate for the current stage:
                let StageEffect::Rate { num, den } = rate else {
                    unreachable!("Hold broke above; MarkDedication normalized above")
                };
                let num_stage = num.max(1);
                let d = WORK_DEN.saturating_mul(den.max(1));
                // worm#274: sparse-material acceleration — while the site is
                let early = s.pieces < EARLY_BAND_PIECES && num == 1 && den == 1;
                let num = if early {
                    num_stage.saturating_mul(EARLY_RATE_NUM)
                } else {
                    num_stage
                };
                let target = profile.stages[s.stage].target_work;
                let remaining = target - s.stage_work;
                // ms needed to deliver `remaining` units at this rate.
                let need = remaining.saturating_mul(d).saturating_sub(s.work_remainder);
                let need_ms = need.saturating_add(num - 1) / num; // ceil
                let mut take = need_ms.min(ms);
                if early {
                    // Cap the delivery so the band ends exactly at the
                    let u_band = (EARLY_BAND_PIECES - s.pieces) * profile.piece_work
                        - (s.stage_work % profile.piece_work);
                    let need_band =
                        u_band.saturating_mul(d).saturating_sub(s.work_remainder);
                    let ms_band = need_band.saturating_add(num - 1) / num; // ceil
                    take = take.min(ms_band);
                }
                let n = take.saturating_mul(num).saturating_add(s.work_remainder);
                let work = n / d;
                s.work_remainder = n % d;
                let before = s.stage_work / profile.piece_work;
                s.stage_work += work;
                s.pieces += s.stage_work / profile.piece_work - before;
                ms -= take;
                if s.stage_work >= target {
                    s.bump(ChangeKind::Stage);
                    if s.stage + 1 < profile.stages.len() {
                        // worm#293: record the rolled stage's completion
                        // instant before the roll hides it (name + cycle
                        // only — pure; no RNG, no wall clock).
                        s.last_stage_complete = Some(StageComplete {
                            stage: profile.stages[s.stage].name.to_string(),
                            cycle: s.cycle,
                        });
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
                let bay = repair.bay.clone();
                s.repair = Some(RepairState {
                    work: repair.work + work,
                    weather: repair.weather,
                    bay,
                });
                ms -= take;
                if s.repair.as_ref().expect("repair vanished").work >= profile.repair_work {
                    let (weather, bay) = {
                        let r = s.repair.as_ref().expect("repair vanished");
                        (r.weather, r.bay.clone())
                    };
                    // Repair complete: the durable scar — the brace a cleared
                    s.bump(ChangeKind::Repair);
                    s.last_scar = Some(Scar {
                        id: format!("scar:{}:{}", s.cycle, s.revision),
                        weather,
                        cycle: s.cycle,
                        revision: s.revision,
                        bay,
                        seam: repair_seam_id(s.cycle, s.revision),
                    });
                    s.repair = None;
                    s.phase = Phase::Working;
                }
            }
            Phase::Holding => {
                // worm#177: the occupied hold is calm — weather does not
                let need = profile.hold_ms - s.hold_elapsed_ms;
                let take = need.min(ms);
                s.hold_elapsed_ms += take;
                ms -= take;
                if s.hold_elapsed_ms >= profile.hold_ms {
                    // worm#187 (K2): on wrap the ending cycle's channel
                    let cooled_cycle = s.cycle;
                    s.cycle += 1;
                    s.stage = 0;
                    s.stage_work = 0;
                    s.hold_elapsed_ms = 0;
                    s.bump(ChangeKind::Renewal);
                    if profile.retains_shelf() {
                        s.last_shelf = Some(Shelf {
                            id: format!("shelf:{}:{}", cooled_cycle, s.revision),
                            channel: renewed_module(profile, cooled_cycle).to_string(),
                            cycle: cooled_cycle,
                            revision: s.revision,
                        });
                    }
                    s.phase = Phase::Working;
                }
            }
        }
    }
    s
}

/// worm#274 force seam: the elapsed ms from the current state until the next
pub fn ms_to_next_change(state: &LandmarkState, profile: &LandmarkProfile) -> u64 {
    debug_assert_eq!(
        state.profile, profile.name,
        "state/profile mismatch: state was created with {:?}",
        state.profile
    );
    debug_assert_eq!(state.version, LANDMARK_VERSION, "unsupported landmark version");
    match state.phase {
        Phase::Working => {
            // Base rate, no front: num = 1, den = 1 (d = WORK_DEN).
            let num_stage = 1u64;
            let d = WORK_DEN;
            let early = state.pieces < EARLY_BAND_PIECES;
            let num = if early {
                num_stage.saturating_mul(EARLY_RATE_NUM)
            } else {
                num_stage
            };
            let target = profile.stages[state.stage].target_work;
            let remaining = target - state.stage_work;
            let need = remaining.saturating_mul(d).saturating_sub(state.work_remainder);
            let need_ms = need.saturating_add(num - 1) / num; // ceil
            if !early {
                return need_ms;
            }
            let u_band = (EARLY_BAND_PIECES - state.pieces) * profile.piece_work
                - (state.stage_work % profile.piece_work);
            let need_band = u_band.saturating_mul(d).saturating_sub(state.work_remainder);
            let ms_band = need_band.saturating_add(num - 1) / num; // ceil
            if ms_band >= need_ms {
                // Stage boundary first (or coincident): land the stage completion.
                need_ms
            } else {
                // Band boundary first: deliver u_band at the early rate (landing
                let carry_after =
                    (ms_band.saturating_mul(num).saturating_add(state.work_remainder)) % d;
                let rem_after = remaining - u_band;
                let need_after = rem_after.saturating_mul(d).saturating_sub(carry_after);
                let need_after_ms = need_after.saturating_add(num_stage - 1) / num_stage;
                ms_band + need_after_ms
            }
        }
        Phase::Repairing => {
            let repair = state.repair.as_ref().expect("repairing without repair state");
            let remaining = profile.repair_work - repair.work;
            // Repair delivery is base rate (num = 1): need = remaining*WORK_DEN - carry.
            remaining.saturating_mul(WORK_DEN).saturating_sub(state.work_remainder)
        }
        Phase::Holding => profile.hold_ms.saturating_sub(state.hold_elapsed_ms),
    }
}

/// worm#274: whether the site is currently in the sparse-material early
/// cadence band (fewer than [`EARLY_BAND_PIECES`] durable pieces). Exposed for
/// the force seam and tests; the band itself lives inside [`advance`].
pub fn early_cadence_active(state: &LandmarkState) -> bool {
    state.pieces < EARLY_BAND_PIECES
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
#[path = "landmark_tests.rs"]
mod tests;
