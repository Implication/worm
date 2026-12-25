//! Pure bounded landmark progression reducer.
use serde::{Deserialize, Serialize};

/// Landmark checkpoint schema version.
pub const LANDMARK_VERSION: u8 = 2;

/// Base work rate: 1 work unit per `WORK_DEN` ms.
pub const WORK_DEN: u64 = 250;

/// Cap on recently applied front ids (O(1) dedupe ring).
pub const FRONT_ID_RING: usize = 8;

pub const OUTCOME_RING: usize = 4;

/// Rate denominator multiplier for slowed stages.
pub const SLOW_DEN: u64 = 2;

/// Bounded prep step work units (thaw/clear/clean/load).
pub const PREP_WORK: u64 = 120;

/// Max unfinished work units a HURRICANE front can strip.
pub const PANEL_WORK: u64 = 360;

/// Sparse-site early cadence: while `pieces < EARLY_BAND_PIECES`, base work runs at `EARLY_RATE_NUM`x.
pub const EARLY_BAND_PIECES: u64 = 3;
pub const EARLY_RATE_NUM: u64 = 4;

/// Weather fronts mirrored from `world_sim::FRONT_WEATHER`.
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
    pub fn is_peak(self) -> bool {
        matches!(self, FrontWeather::Storm | FrontWeather::Hurricane | FrontWeather::Snowstorm)
    }

    pub fn prep_kind(self) -> Option<PrepKind> {
        match self {
            FrontWeather::Snow | FrontWeather::Snowstorm => Some(PrepKind::Thaw),
            FrontWeather::Ashfall | FrontWeather::Lavarain => Some(PrepKind::Clean),
            _ => None,
        }
    }

    pub fn is_shield(self) -> bool {
        matches!(self, FrontWeather::Ashfall | FrontWeather::Lavarain)
    }

    pub fn rate_den_over(self, stage_name: &str) -> u64 {
        match (self, stage_name) {
            (FrontWeather::Rain, "GLAZING") => SLOW_DEN,
            (FrontWeather::Wetfog, "BRIDGE_LIFT") => SLOW_DEN,
            _ => 1,
        }
    }

    pub fn guides_lift_over(self, stage_name: &str) -> bool {
        self == FrontWeather::Wetfog && stage_name == "BRIDGE_LIFT"
    }

    pub fn strips_panel(self) -> bool {
        self == FrontWeather::Hurricane
    }
}

/// Bounded prep step queued before stage work resumes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum PrepKind {
    Thaw,
    Clean,
    Load,
}

/// Per-stage weather front effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageEffect {
    /// Deliver `num` work units per `WORK_DEN * den` ms.
    Rate { num: u64, den: u64 },
    /// Pause stage work for the observed window.
    Hold,
    /// Set `dedication_marked` while work proceeds at base rate.
    MarkDedication,
}

/// Simulated front overlap; repeated `id`s are deduplicated via [`FRONT_ID_RING`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FrontSignal {
    pub id: u64,
    pub weather: FrontWeather,
}

/// Construction stage; `target_work` must be a positive multiple of `piece_work`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StageSpec {
    pub name: &'static str,
    pub target_work: u64,
}

/// Code-owned pacing and bay profile per theme (not persisted).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LandmarkProfile {
    pub name: &'static str,
    pub stages: &'static [StageSpec],
    pub piece_work: u64,
    /// Quiet hold after a finished cycle.
    pub hold_ms: u64,
    pub repair_work: u64,
    /// Visual crew-activity beat (derived only, never gates work).
    pub crew_activity_ms: u64,
    pub bays: &'static [&'static str],
    /// Home bay per stage (parallel to `stages`, subset of `bays`).
    pub stage_bays: &'static [&'static str],
    pub exposed_bays: &'static [&'static str],
    /// Module renewed per cycle (deterministic by cycle number).
    pub renewal_modules: &'static [&'static str],
}

impl LandmarkProfile {
    pub fn cycle_work_ms(&self) -> u64 {
        self.stages
            .iter()
            .map(|s| s.target_work)
            .sum::<u64>()
            .saturating_mul(WORK_DEN)
    }

    /// Max elapsed ms per advance (one full cycle plus hold); excess is discarded.
    pub fn max_gap_ms(&self) -> u64 {
        self.cycle_work_ms().saturating_add(self.hold_ms)
    }

    pub fn bay_of_stage(&self, stage: usize) -> &'static str {
        self.stage_bays.get(stage).copied().unwrap_or(self.bays[0])
    }

    pub fn is_exposed_bay(&self, bay: &str) -> bool {
        self.exposed_bays.contains(&bay)
    }

    pub fn prep_target_ms(&self) -> u64 {
        PREP_WORK.saturating_mul(WORK_DEN)
    }

    pub fn peak_front(&self, w: FrontWeather) -> bool {
        match self.name {
            "GARDEN" => matches!(w, FrontWeather::Storm | FrontWeather::Snowstorm),
            "CYBER" => w.is_peak(),
            "VOLCANO" => w == FrontWeather::Storm,
            _ => false,
        }
    }

    pub fn strips_panel_front(&self, w: FrontWeather) -> bool {
        match self.name {
            "CYBER" => w.strips_panel(),
            _ => false,
        }
    }

    pub fn shields_front(&self, w: FrontWeather) -> bool {
        match self.name {
            "CYBER" => w.is_shield(),
            _ => false,
        }
    }

    pub fn prep_for(&self, w: FrontWeather) -> Option<PrepKind> {
        match self.name {
            "GARDEN" => match w {
                FrontWeather::Snow | FrontWeather::Snowstorm => Some(PrepKind::Load),
                _ => None,
            },
            "VOLCANO" => match w {
                FrontWeather::Ashfall => Some(PrepKind::Load),
                _ => None,
            },
            "CYBER" => w.prep_kind(),
            _ => None,
        }
    }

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
            "VOLCANO" => match (w, stage_name) {
                (FrontWeather::Rain, "AUTUMN_OVERFLOW") => StageEffect::Hold,
                (FrontWeather::Lavarain, "AUTUMN_OVERFLOW") => StageEffect::Rate { num: 2, den: 1 },
                _ => StageEffect::Rate { num: 1, den: 1 },
            },
            _ => StageEffect::Rate { num: 1, den: 1 },
        }
    }

    pub fn peak_repair_bay(&self, w: FrontWeather) -> Option<&'static str> {
        match self.name {
            "VOLCANO" if w == FrontWeather::Storm => Some("HARBOR"),
            _ => None,
        }
    }

    pub fn retains_shelf(&self) -> bool {
        self.name == "VOLCANO"
    }
}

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
        bays: &[
            "WORK_DECK",
            "CORE_WEST",
            "CORE_EAST",
            "BRIDGE_SPAN",
            "CROWN",
            "GLAZING",
        ],
        stage_bays: &["CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "GLAZING", "CROWN"],
        exposed_bays: &["CORE_WEST", "CORE_EAST", "BRIDGE_SPAN", "CROWN", "GLAZING"],
        renewal_modules: &["WEST_WING", "EAST_WING", "ROOF_CROWN"],
    }
}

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
        bays: &[
            "SIDE_BOUGH",
            "CRADLE_FORK",
            "LASHED_STAIR",
            "PLANK_CROSSING",
            "COPPER_ROOF",
            "LANTERN_SHRINE",
        ],
        stage_bays: &[
            "SIDE_BOUGH",
            "CRADLE_FORK",
            "LASHED_STAIR",
            "PLANK_CROSSING",
            "COPPER_ROOF",
            "LANTERN_SHRINE",
        ],
        exposed_bays: &["SIDE_BOUGH", "LASHED_STAIR", "PLANK_CROSSING", "COPPER_ROOF"],
        renewal_modules: &["SIDE_WALK", "FESTIVAL_LANTERN_ROUTE"],
    }
}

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
        bays: &["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
        stage_bays: &[
            "SHORE_PATH",
            "SUMMIT_VENT",
            "OVERFLOW_FLANK",
            "OVERFLOW_FLANK",
        ],
        exposed_bays: &["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
        renewal_modules: &["TONGUE_EAST", "TONGUE_SOUTH", "TONGUE_WEST"],
    }
}

pub fn landmark_profile_for(theme: &str) -> Option<LandmarkProfile> {
    match theme {
        "CYBER" => Some(cyber_profile()),
        "GARDEN" => Some(garden_profile()),
        "VOLCANO" => Some(volcano_profile()),
        _ => None,
    }
}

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Site {
    pub theme: String,
    pub seed: i32,
    pub site_id: String,
}

pub fn site_id(theme: &str, seed: i32) -> String {
    format!("{}:{}", theme.to_lowercase(), seed)
}

pub fn renewed_module(profile: &LandmarkProfile, cycle: u64) -> &'static str {
    if profile.renewal_modules.is_empty() {
        return "";
    }
    // Cycle 1 is the initial build; cycle 2 starts at module 0.
    let idx = ((cycle.saturating_sub(2)) % profile.renewal_modules.len() as u64) as usize;
    profile.renewal_modules[idx]
}

pub fn repair_seam_id(cycle: u64, revision: u64) -> String {
    format!("seam:{}:{}", cycle, revision)
}

fn strip_unfinished_panel(s: &mut LandmarkState, profile: &LandmarkProfile) {
    let piece = profile.piece_work;
    if piece == 0 {
        return;
    }
    let unfinished = s.stage_work % piece;
    let strip = unfinished.min(PANEL_WORK);
    s.stage_work -= strip;
    // `pieces` is untouched: only unfinished in-progress work is stripped.
}

/// Transient work phase (never decrements `pieces` or `revision`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Phase {
    Working,
    Repairing,
    Holding,
}

/// Durable repair scar carried across cycles (latest wins).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Scar {
    pub id: String,
    pub weather: FrontWeather,
    pub cycle: u64,
    pub revision: u64,
    #[serde(default)]
    pub bay: String,
    #[serde(default)]
    pub seam: String,
}

/// Durable cooled shelf retained on renewal (VOLCANO, latest wins).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shelf {
    pub id: String,
    pub channel: String,
    pub cycle: u64,
    pub revision: u64,
}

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Change {
    pub id: String,
    pub kind: ChangeKind,
    pub cycle: u64,
    pub revision: u64,
}

/// Wire-form action keys for resident work outcomes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OutcomeAction {
    SecuredHold,
    CompletedRepair,
    StageComplete,
    RenewedSite,
    DivertedShipment,
    OddDetail,
}

/// Resident work outcome recorded against a project transition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Outcome {
    pub id: String,
    pub action: OutcomeAction,
    pub detail: String,
    pub resident_id: u8,
    pub resident_name: String,
    pub archetype: String,
    pub change_id: String,
    pub cycle: u64,
    pub revision: u64,
    /// Processed elapsed (`anchor_ms`) at record time (no wall clock).
    pub at_ms: u64,
    pub delay_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairState {
    pub work: u64,
    pub weather: FrontWeather,
    #[serde(default)]
    pub bay: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrepState {
    pub ms_done: u64,
    pub weather: FrontWeather,
}

/// Most recent rolled (non-final) stage completion, exposed because the stage
/// roll advances immediately inside [`advance`]. Final stages park in
/// `Phase::Holding` and are not recorded here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StageComplete {
    pub stage: String,
    pub cycle: u64,
}

/// Full O(1)-sized landmark project state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LandmarkState {
    pub version: u8,
    pub profile: String,
    pub site: Site,
    pub phase: Phase,
    pub cycle: u64,
    pub stage: usize,
    pub stage_work: u64,
    /// Irreversible completed pieces across all cycles.
    pub pieces: u64,
    /// Irreversible major-change counter.
    pub revision: u64,
    pub hold_elapsed_ms: u64,
    pub repair: Option<RepairState>,
    #[serde(default)]
    pub prep: Option<PrepState>,
    pub last_scar: Option<Scar>,
    #[serde(default)]
    pub dedication_marked: bool,
    #[serde(default)]
    pub last_shelf: Option<Shelf>,
    pub last_change: Option<Change>,
    #[serde(default)]
    pub recent_outcomes: Vec<Outcome>,
    #[serde(default)]
    pub last_stage_complete: Option<StageComplete>,
    /// Total processed elapsed ms (drives `crew_activity_index` only).
    anchor_ms: u64,
    /// Integer-remainder carry for work accrual (`< WORK_DEN`).
    work_remainder: u64,
    /// Ring of recently applied front ids (`<= FRONT_ID_RING`).
    applied_fronts: Vec<u64>,
}

/// Visual crew-activity beat index from processed elapsed (never gates work).
pub fn crew_activity_index(state: &LandmarkState, profile: &LandmarkProfile) -> u64 {
    state.anchor_ms / profile.crew_activity_ms
}

/// Initialize a landmark project; panics if stage targets are not positive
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

/// Pure reducer advancing landmark state by `elapsed_ms` (capped at `max_gap_ms`).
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
    let gap = elapsed_ms.min(profile.max_gap_ms());
    if gap == 0 {
        return s;
    }
    s.anchor_ms = s.anchor_ms.saturating_add(gap);

    let was_working = s.phase == Phase::Working;
    let shielded = front.map_or(false, |f| profile.shields_front(f.weather));
    if let Some(f) = front {
        if !s.applied_fronts.contains(&f.id) {
            if was_working {
                if profile.strips_panel_front(f.weather) {
                    strip_unfinished_panel(&mut s, profile);
                }
                if s.prep.is_none() && profile.prep_for(f.weather).is_some() {
                    s.prep = Some(PrepState {
                        ms_done: 0,
                        weather: f.weather,
                    });
                }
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
            // Record id even if gated so repeated ids never reapply.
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
                if shielded {
                    break;
                }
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
                if let Some(prep) = &s.prep {
                    let prep_target = profile.prep_target_ms();
                    let prep_remaining = prep_target.saturating_sub(prep.ms_done);
                    let take_prep = prep_remaining.min(ms);
                    s.prep.as_mut().expect("prep checked above").ms_done += take_prep;
                    ms -= take_prep;
                    if s.prep.as_ref().expect("prep checked above").ms_done >= prep_target {
                        s.prep = None;
                    }
                    if ms == 0 {
                        continue;
                    }
                }
                let StageEffect::Rate { num, den } = rate else {
                    unreachable!("Hold broke above; MarkDedication normalized above")
                };
                let num_stage = num.max(1);
                let d = WORK_DEN.saturating_mul(den.max(1));
                let early = s.pieces < EARLY_BAND_PIECES && num == 1 && den == 1;
                let num = if early {
                    num_stage.saturating_mul(EARLY_RATE_NUM)
                } else {
                    num_stage
                };
                let target = profile.stages[s.stage].target_work;
                let remaining = target - s.stage_work;
                let need = remaining.saturating_mul(d).saturating_sub(s.work_remainder);
                let need_ms = need.saturating_add(num - 1) / num;
                let mut take = need_ms.min(ms);
                if early {
                    // Cap take so the early-cadence band ends exactly at EARLY_BAND_PIECES.
                    let u_band = (EARLY_BAND_PIECES - s.pieces) * profile.piece_work
                        - (s.stage_work % profile.piece_work);
                    let need_band =
                        u_band.saturating_mul(d).saturating_sub(s.work_remainder);
                    let ms_band = need_band.saturating_add(num - 1) / num;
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
                        s.last_stage_complete = Some(StageComplete {
                            stage: profile.stages[s.stage].name.to_string(),
                            cycle: s.cycle,
                        });
                        s.stage += 1;
                        s.stage_work = 0;
                    } else {
                        // Leave stage_work at target until renewal to signal completion.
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
                let need = profile.hold_ms - s.hold_elapsed_ms;
                let take = need.min(ms);
                s.hold_elapsed_ms += take;
                ms -= take;
                if s.hold_elapsed_ms >= profile.hold_ms {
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

/// Elapsed ms (calm, no front) until the next major change.
pub fn ms_to_next_change(state: &LandmarkState, profile: &LandmarkProfile) -> u64 {
    debug_assert_eq!(
        state.profile, profile.name,
        "state/profile mismatch: state was created with {:?}",
        state.profile
    );
    debug_assert_eq!(state.version, LANDMARK_VERSION, "unsupported landmark version");
    match state.phase {
        Phase::Working => {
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
            let need_ms = need.saturating_add(num - 1) / num;
            if !early {
                return need_ms;
            }
            let u_band = (EARLY_BAND_PIECES - state.pieces) * profile.piece_work
                - (state.stage_work % profile.piece_work);
            let need_band = u_band.saturating_mul(d).saturating_sub(state.work_remainder);
            let ms_band = need_band.saturating_add(num - 1) / num;
            if ms_band >= need_ms {
                need_ms
            } else {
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
            remaining.saturating_mul(WORK_DEN).saturating_sub(state.work_remainder)
        }
        Phase::Holding => profile.hold_ms.saturating_sub(state.hold_elapsed_ms),
    }
}

pub fn early_cadence_active(state: &LandmarkState) -> bool {
    state.pieces < EARLY_BAND_PIECES
}

impl LandmarkState {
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

pub fn record_outcome(state: &LandmarkState, outcome: Outcome) -> LandmarkState {
    let mut s = state.clone();
    s.recent_outcomes.push(outcome);
    if s.recent_outcomes.len() > OUTCOME_RING {
        let excess = s.recent_outcomes.len() - OUTCOME_RING;
        s.recent_outcomes.drain(0..excess);
    }
    s
}

pub fn processed_elapsed_ms(state: &LandmarkState) -> u64 {
    state.anchor_ms
}

#[cfg(test)]
#[path = "landmark_tests.rs"]
mod tests;
