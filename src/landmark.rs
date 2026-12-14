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
//! CYBER is the first activated profile and GARDEN the second (worm#184,
//! epic J leaf 3); every other theme returns `None` (absent landmark)
//! until its profile lands.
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
//!
//! # GARDEN pacing (worm#184, epic J leaf 3 — the second activated profile)
//!
//! The old cedar stays permanent; each cycle the project grows a *side
//! bough* and lets the builders work into it. Biological readiness and
//! installed craft are distinct stages, and a structure can never precede
//! its branch — the stage order below is the contract (renewal restarts at
//! BOUGH, so the branch always leads):
//!
//! | Stage       | Socket (home bay) | Class    | Target work |
//! |-------------|-------------------|----------|-------------|
//! | BOUGH       | SIDE_BOUGH        | growth   | 1440        |
//! | CRADLE      | CRADLE_FORK       | craft    | 720         |
//! | STAIR       | LASHED_STAIR      | craft    | 720         |
//! | CROSSING    | PLANK_CROSSING    | craft    | 720         |
//! | ROOF        | COPPER_ROOF       | craft    | 1440        |
//! | DEDICATION  | LANTERN_SHRINE    | festival | 720         |
//!
//! Pacing matches the CYBER v1 envelope (piece 3 min, cycle 24 min, hold
//! 15 min, repair 90 s, crew beat 15 s, max gap 39 min), re-cut to the
//! garden's growth → joinery → festival order: 8 pieces per cycle. Renewal
//! renews ONE named module per cycle — SIDE_WALK, then FESTIVAL_LANTERN_
//! ROUTE, cycling (deterministic by cycle number) — never the whole tree:
//! the completed canopy, the old cedar and the durable scar persist.
//!
//! ## Front policy (profile-owned — worm#184)
//!
//! Every weather consequence is decided by the activated profile, never by
//! the weather alone ([`LandmarkProfile::stage_effect`] and friends). The
//! GARDEN table (the garden roster in `ui/src/data.js` excludes HURRICANE,
//! ASHFALL and LAVARAIN — those map to NEUTRAL project behavior here):
//!
//! | Front      | Effect over the GARDEN stages                                |
//! |------------|--------------------------------------------------------------|
//! | RAIN       | BOUGH 2× rate (encourages growth); CRADLE/STAIR/CROSSING/    |
//! |            | ROOF half rate (slows joinery); DEDICATION neutral            |
//! | WETFOG     | holds CROSSING (the high crossing): the window is consumed   |
//! |            | with no work and no prep charge — bounded, never a gate       |
//! | PETALS     | marks the dedication when ready: durable `dedication_marked` |
//! |            | with work proceeding at base rate — a celebration, not a gate |
//! | SNOW       | loads the supports: bounded brush-off prep step (LOAD)       |
//! | SNOWSTORM  | peak: bounded repair, then the LOAD prep after it            |
//! | STORM      | peak: closes one exposed span — bounded repair ending in the |
//! |            | durable pale splice (scar: named bay + seam)                 |
//! | HURRICANE  | NEUTRAL (unsupported in the garden roster: no strip, no      |
//! |            | repair, no prep)                                             |
//! | ASHFALL    | NEUTRAL (no shield, no clean)                                |
//! | LAVARAIN   | NEUTRAL (no shield, no clean)                                |
//!
//! Clear weather permits the braced repair: a cleared peak front leaves
//! the durable pale splice (`last_scar` bay + `seam`), and *no stage ever
//! requires a particular weather to finish* — every effect is bounded and
//! work resumes when the front clears.
//!
//! Client-only atmosphere: FOG, FIREFLIES, METEORS and CLEAR are GARDEN
//! display weathers outside the server front pool — they never reach the
//! reducer (`front_signal_of` maps only the nine pool weathers), and the
//! landmark block drives no client weather visuals. Scenery only: nothing
//! here feeds worm sensors, collision, path, scoring, hazard, terrain or
//! progress in either direction.
//!
//! # VOLCANO pacing (worm#187, epic K leaf 2 — the third activated profile)
//!
//! The island lives in **four seasons**, one per stage, on the same
//! measured envelope as CYBER/GARDEN (piece 3 min, season 6 min, cycle
//! 24 min, hold 15 min, repair 90 s, crew beat 15 s, max gap 39 min). A
//! cycle is one island year; the season *is* the stage name and the
//! within-season work is the stage work against target — no separate
//! season clock exists anywhere (the journal day and the global weather
//! keep owning their own domains and never schedule geology):
//!
//! | Season (stage)    | Socket (home bay) | Target work |
//! |-------------------|-------------------|-------------|
//! | SPRING_RUNOFF     | SHORE_PATH        | 1440        |
//! | SUMMER_PRESSURE   | SUMMIT_VENT       | 1440        |
//! | AUTUMN_OVERFLOW   | OVERFLOW_FLANK    | 1440        |
//! | WINTER_CRUST      | OVERFLOW_FLANK    | 1440        |
//!
//! Spring runoff washes the shore paths, summer pressure builds under
//! the summit vent, autumn overflow sends the cycle's tongue down the
//! overflow flank, and winter crusts it and recovers. The crust forms
//! where the tongue overflowed (one home socket across the two seasons);
//! the harbor is the socket the storm acts on and never a work stage
//! (like CYBER's sheltered staging deck, a bay without a stage).
//!
//! ## Channels and the one cooled shelf (worm#187)
//!
//! The site's lava channels are the small deterministic renewal set —
//! TONGUE_EAST, TONGUE_SOUTH, TONGUE_WEST — and the cycle's active
//! channel is [`renewed_module`] (deterministic by cycle: cycles 1–2
//! overflow EAST, cycle 3 SOUTH, cycle 4 WEST, cycling; the first two
//! cycles sharing EAST is a re-overflow on the same flank, so the first
//! renewal visibly extends the existing shelf). On each wrap the ending
//! cycle's channel cools into ONE durable basalt shelf
//! ([`LandmarkState::last_shelf`], latest wins): the island retains
//! exactly one previous cooled shelf — bounded state, no hard reset
//! (`pieces`/`revision`/scar carry on) and no infinite land growth. The
//! previous shelf and the current channel reconstruct from the wire
//! snapshot alone (`last_shelf.channel` + `renewed_module`), so K3
//! (worm#189) never needs profile internals.
//!
//! ## Front policy (profile-owned — worm#187)
//!
//! | Front      | Effect over the VOLCANO stages                              |
//! |------------|-------------------------------------------------------------|
//! | RAIN       | AUTUMN_OVERFLOW: the exposed tongue is quenched into crust — |
//! |            | bounded Hold (window consumed, work preserved, resumes when  |
//! |            | the front clears); neutral in the other seasons              |
//! | STORM      | peak (the only VOLCANO peak): bounded repair that names the  |
//! |            | HARBOR — the storm closes it, the repair reopens it, and the |
//! |            | durable scar names the harbor + seam. Never flips a season.  |
//! | ASHFALL    | loads the paths: bounded LOAD prep step charged before work  |
//! |            | resumes (any season); no shield                              |
//! | LAVARAIN   | AUTUMN_OVERFLOW: sustains the active channel at 2× rate;     |
//! |            | no shield, no clean (unlike CYBER)                           |
//! | SNOW / SNOWSTORM / HURRICANE / PETALS / WETFOG | NEUTRAL — outside |
//! |            | the volcano roster (the client `weatherSupport` exclusion is  |
//! |            | honoured server-side: no repair, no strip, no prep)          |
//!
//! A quiet cycle with no front is the norm: the hold is calm, seasons
//! progress on elapsed alone, and no stage ever requires a particular
//! weather to finish. The RAIN/LAVARAIN consequences scope to
//! AUTUMN_OVERFLOW — the season the tongue is exposed and flowing, and
//! always past the worm#274 early band (pieces ≥ 4 there), so the
//! calm-vs-front traces stay exact. EMBERFALL is display-only atmosphere
//! (the client VOLCANO `weatherHint`): it is outside the nine-weather
//! server front pool, so `front_signal_of` never maps it and the reducer
//! never sees it. Scenery only: nothing here feeds worm sensors,
//! collision, path, scoring, hazard, terrain or progress in either
//! direction.
use serde::{Deserialize, Serialize};

/// Checkpoint schema version for the landmark block (H2 will persist this).
/// Bump on any incompatible state-shape change.
///
/// v2 (worm#177, epic I leaf 2): the CYBER stage list is re-cut to the
/// stable construction stages (FOUNDATION / CORES / BRIDGE_LIFT / GLAZING /
/// CROWN_TEST + the OCCUPIED_HOLD hold), so a persisted `stage` index no
/// longer means what it did in v1 (and a v1 `stage_work` can exceed the new
/// stage target — an underflow hazard). Old blobs are therefore dropped by
/// the existing version gate in `World::from_checkpoint` (non-destructive
/// regenesis at the next observed tick), never migrated. The state shape is
/// otherwise additive (`prep`, scar/repair `bay`+`seam`). worm#184 (J3)
/// stays additive within v2: `dedication_marked` (serde-default) and the
/// GARDEN profile; no persisted shape change.
pub const LANDMARK_VERSION: u8 = 2;

/// Base work rate denominator: 1 work unit per `WORK_DEN` ms at the base
/// rate. worm#184 (J3) generalizes delivery to `num` units per
/// `WORK_DEN * den` ms (the profile-owned stage effect): the integer carry
/// threads both factors, and completion lands the carry within `num - 1`
/// units of zero for the activated profiles' rate pairs, so segment
/// delivery still lands exactly on stage targets (chunk-invariant, see
/// [`advance`]).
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
// worm#177 (I2) weather-work modifiers — all bounded, all integer
// ---------------------------------------------------------------------------

/// Rate denominator multiplier for a slowed stage: while a slowing front is
/// observed over its target stage, work delivery uses `WORK_DEN * SLOW_DEN`
/// (RAIN over GLAZING, WETFOG over BRIDGE_LIFT — worm#177 work item 2).
/// SLOW_DEN = 2 is exactly half rate.
pub const SLOW_DEN: u64 = 2;

/// Bounded thaw/clear step (SNOW family) or clean step (ASHFALL/LAVARAIN):
/// `PREP_WORK * WORK_DEN` ms of elapsed charged to the step before stage
/// work resumes, queued once per front id and never stacked. 120 units =
/// 30 s — a visible bounded delay, a fraction of the 90 s repair.
pub const PREP_WORK: u64 = 120;

/// One unfinished panel a HURRICANE front can strip for reinstallation:
/// at most `PANEL_WORK` work units of *in-progress* stage work (the
/// progress inside the current unfinished piece), so completed pieces —
/// the "completed floors" — are never un-completed. 360 units = half a
/// piece = 90 s of base work to reinstall.
pub const PANEL_WORK: u64 = 360;

// ---------------------------------------------------------------------------
// worm#274 sparse-material acceleration — an explicit early-cadence band
// ---------------------------------------------------------------------------
//
// Owner feedback (worm#274): a fresh site shows no movement for minutes, so
// the build story never reads as *happening*. The short-term fix is a
// sparse-material band: while a site has installed fewer than
// [`EARLY_BAND_PIECES`] durable pieces, work is delivered at
// [`EARLY_RATE_NUM`] units per `WORK_DEN * den` ms (the front's `den` still
// threads), so the first visible pieces land inside a ~30–60 s observation
// window instead of every 3 min. With `piece_work = 720` and `WORK_DEN = 250`,
// one piece takes `720 * 250 / 4 = 45 000 ms` (45 s) inside the band.
//
// The band is deliberately narrow and bounded:
// - It is keyed on the *durable-piece count* (`pieces`), which is monotonic,
//   so it only ever applies to a genuinely sparse (fresh) site — a renewal
//   keeps the completed pieces and never re-enters the band.
// - It never overlaps the front-slowed CYBER stages: RAIN over GLAZING and
//   WETFOG over BRIDGE_LIFT both start at piece 4+, past the band, so the
//   early build is never buried by the rain baseline (the worm#177 weather
//   story still applies once the site is no longer sparse).
// - Delivery stays integer and associative: the band caps each delivery at
//   the exact ms that lands the `EARLY_BAND_PIECES`-th piece, so the split
//   point is a pure function of state and chunk-invariance is preserved (see
//   [`advance`] and `one_large_vs_many_small_advances_agree`).
// - No persisted shape change: the band is derived from `pieces`, so
//   `LANDMARK_VERSION` stays 2 and old blobs replay unchanged.

/// While `pieces < EARLY_BAND_PIECES` the site is *sparse* and work is
/// delivered at [`EARLY_RATE_NUM`]× the stage rate (worm#274). 3 durable
/// pieces of early momentum before the cadence settles to the profile's
/// base rate.
pub const EARLY_BAND_PIECES: u64 = 3;

/// Work units delivered per `WORK_DEN * den` ms while the site is sparse
/// (worm#274). 4 = the first pieces land every 45 s (a ~30–60 s window)
/// instead of every 3 min. The front's `den` multiplier still threads
/// (num = stage_num × EARLY_RATE_NUM, den unchanged), and `den >= 1` keeps
/// `WORK_DEN * den >= EARLY_RATE_NUM` for every profile rate pair, so a
/// band-capped delivery lands the boundary piece exactly.
pub const EARLY_RATE_NUM: u64 = 4;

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
    /// STORM/HURRICANE/SNOWSTORM); peak fronts open the one bounded repair
    /// that ends in a durable scar (v1 behaviour, worm#177 keeps it and
    /// adds the affected-bay/brace publication).
    pub fn is_peak(self) -> bool {
        matches!(self, FrontWeather::Storm | FrontWeather::Hurricane | FrontWeather::Snowstorm)
    }

    /// worm#177 work item 2 — the bounded prep step a front queues (once per
    /// front id, never stacked): the SNOW family adds a thaw/clear step,
    /// ASHFALL/LAVARAIN add a clean step after shielding exposed work.
    /// Everything else queues no prep.
    pub fn prep_kind(self) -> Option<PrepKind> {
        match self {
            FrontWeather::Snow | FrontWeather::Snowstorm => Some(PrepKind::Thaw),
            FrontWeather::Ashfall | FrontWeather::Lavarain => Some(PrepKind::Clean),
            _ => None,
        }
    }

    /// worm#177 work item 2 — ASHFALL/LAVARAIN shield exposed work: while
    /// one of these fronts is observed over a window, stage work (and any
    /// queued prep) is held for that window. Bounded: the hold lasts only
    /// while the front is observed (production fronts are 11–25 s; a single
    /// advance is capped at `max_gap_ms`).
    pub fn is_shield(self) -> bool {
        matches!(self, FrontWeather::Ashfall | FrontWeather::Lavarain)
    }

    /// worm#177 work item 2 — the continuous rate modifier: the work
    /// denominator multiplier while this front is observed over
    /// `stage_name`. 1 = base rate. This is the CYBER table (worm#184:
    /// reached through [`LandmarkProfile::stage_effect`], which owns each
    /// profile's consequences): RAIN slows GLAZING, WETFOG puts BRIDGE_LIFT
    /// lifting on a guide line (both exactly half rate).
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
/// (worm#177: routine weather overhead — never stacked, no revision bump,
/// no scar). Serde UPPERCASE on the wire. worm#184 (J3): the kind is
/// profile-owned — CYBER keeps THAW/CLEAN; GARDEN adds LOAD (snow loads
/// the supports). Additive: no pre-#184 block can carry LOAD (GARDEN had
/// no landmark before this profile), so the validator stays strict.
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
/// activated profile. The weather's consequence is profile-owned: the
/// same front means different things in different themes, and a front
/// outside a theme's roster maps to the neutral `Rate { num: 1, den: 1 }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageEffect {
    /// Work delivery at `num` units per `WORK_DEN * den` ms (`num >= 1`,
    /// `den >= 1`; num > 1 encourages, den > 1 slows). The integer carry
    /// threads both factors, so delivery stays associative (see
    /// [`advance`]).
    Rate { num: u64, den: u64 },
    /// The stage's work is held for the observed window: the window is
    /// consumed with no stage work and no prep charge. Bounded by the
    /// window cap and never a completion gate — work resumes when the
    /// front clears (worm#184: WETFOG holds the GARDEN high crossing).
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
    /// (`hold_ms`, `Phase::Holding`) is the cycle's final *named* stage —
    /// worm#177 publishes it as `OCCUPIED_HOLD` (index `stages.len()`)
    /// rather than a work stage, because the hold is time-bounded, not
    /// work-bounded.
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
    //
    // Every weather consequence is decided by the activated profile, never
    // by the weather alone. CYBER delegates 1:1 to the worm#177 table (its
    // snapshots are therefore unchanged); GARDEN gets the worm#184 table
    // (HURRICANE/ASHFALL/LAVARAIN — outside the garden roster — map to
    // NEUTRAL). A profile without a dedicated policy fails safe to NEUTRAL
    // rather than inheriting another theme's consequences.

    /// Whether this profile treats a front as peak (the bounded repair
    /// trigger). CYBER: STORM/HURRICANE/SNOWSTORM (worm#177). GARDEN:
    /// STORM/SNOWSTORM — HURRICANE is neutral there.
    pub fn peak_front(&self, w: FrontWeather) -> bool {
        match self.name {
            "GARDEN" => matches!(w, FrontWeather::Storm | FrontWeather::Snowstorm),
            "CYBER" => w.is_peak(),
            // worm#187 (K2): STORM is the only VOLCANO peak — the storm
            // closes the harbor and the bounded repair reopens it.
            // HURRICANE/SNOWSTORM are outside the volcano roster
            // (neutral, honouring the client `weatherSupport` exclusion).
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
    /// front id, never stacked). CYBER: SNOW family → Thaw, ASHFALL/
    /// LAVARAIN → Clean (worm#177). GARDEN: SNOW family → Load (snow loads
    /// the supports); everything else none.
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
    /// CYBER: the worm#177 rate table (RAIN slows GLAZING, WETFOG puts
    /// BRIDGE_LIFT on a guide line — both exactly half rate). GARDEN: the
    /// worm#184 table (RAIN encourages BOUGH 2× and slows the joinery
    /// stages; WETFOG holds CROSSING; PETALS marks a ready DEDICATION).
    /// Unknown stage names and unsupported fronts are neutral.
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
            // crust (bounded Hold — the window is consumed with the work
            // preserved; it resumes when the front clears); LAVARAIN
            // sustains the active channel at 2× rate (no shield, no
            // clean). Both scope to AUTUMN_OVERFLOW — the season the
            // tongue is exposed and flowing, and always past the worm#274
            // early band (pieces ≥ 4 there), so the calm-vs-front traces
            // stay exact. Everything else (including the roster-excluded
            // SNOW/SNOWSTORM/HURRICANE/PETALS/WETFOG) is neutral.
            "VOLCANO" => match (w, stage_name) {
                (FrontWeather::Rain, "AUTUMN_OVERFLOW") => StageEffect::Hold,
                (FrontWeather::Lavarain, "AUTUMN_OVERFLOW") => StageEffect::Rate { num: 2, den: 1 },
                _ => StageEffect::Rate { num: 1, den: 1 },
            },
            _ => StageEffect::Rate { num: 1, den: 1 },
        }
    }

    /// worm#187 (K2): the named bay a peak front's bounded repair works
    /// in. Default (CYBER/GARDEN — `None`): the stage's home bay, so
    /// their snapshots are unchanged by construction. VOLCANO: the STORM
    /// closes the harbor, so the repair names HARBOR and the durable
    /// scar records the closure ("delays harbor reopening").
    pub fn peak_repair_bay(&self, w: FrontWeather) -> Option<&'static str> {
        match self.name {
            "VOLCANO" if w == FrontWeather::Storm => Some("HARBOR"),
            _ => None,
        }
    }

    /// worm#187 (K2): whether the site retains ONE previous cooled shelf
    /// on each cycle wrap (the ending cycle's channel cools into a
    /// durable basalt shelf — [`LandmarkState::last_shelf`]). VOLCANO
    /// only: the island's land story is bounded — one cooled shelf
    /// retained, no hard reset, no infinite land growth.
    pub fn retains_shelf(&self) -> bool {
        self.name == "VOLCANO"
    }
}

/// CYBER v1 stage pacing (worm#172 targets, re-cut by worm#177 to the
/// stable construction stages — same measured cadence):
///
/// - piece = 720 units = 3 min (2–4 min band),
/// - FOUNDATION 2 / CORES 2 / BRIDGE_LIFT 1 / GLAZING 2 / CROWN_TEST 1
///   pieces → cycle = 8 pieces = 24 min (major change within the
///   half-hour target),
/// - hold = 15 min (long occupied hold — the sixth named stage),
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
        // mirroring the I1 east-worksite components (two offset cores, the
        // hoisted span across the gap, the crown, the glazed faces, the
        // staging deck). Never renamed or extended across cycles.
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
/// permanent; each cycle grows a *side bough* and lets the builders work
/// into it. Same measured envelope as CYBER v1 (piece 3 min, cycle 24 min,
/// hold 15 min, repair 90 s, crew beat 15 s, max gap 39 min), re-cut to the
/// garden's biological-readiness → installed-craft → festival order:
///
/// - BOUGH 2 / CRADLE 1 / STAIR 1 / CROSSING 1 / ROOF 2 / DEDICATION 1
///   pieces → cycle = 8 pieces = 24 min,
/// - a structure can never precede its branch (BOUGH is stage 0 and the
///   stage order is the contract; renewal restarts at BOUGH),
/// - renewal renews ONE named module (SIDE_WALK, then FESTIVAL_LANTERN_
///   ROUTE, cycling) — never the whole tree; the completed canopy persists.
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
        // garden's fixed composition. The old cedar itself is permanent
        // scenery, never a work socket. CRADLE_FORK (lashed into a living
        // fork under the canopy) and LANTERN_SHRINE (tucked into the fork)
        // are sheltered; the rest are open to weather. Never renamed or
        // extended across cycles.
        bays: &[
            "SIDE_BOUGH",
            "CRADLE_FORK",
            "LASHED_STAIR",
            "PLANK_CROSSING",
            "COPPER_ROOF",
            "LANTERN_SHRINE",
        ],
        // One home socket per stage (parallel to `stages`): the bough
        // extends first, the cradle lashes into the fork, the stair climbs
        // to it, the crossing spans the gully, the roof covers the shrine,
        // the lanterns are dedicated.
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
/// in four seasons — one per stage, on the same measured envelope as
/// CYBER/GARDEN (piece 3 min, season 6 min, cycle 24 min = 8 pieces,
/// hold 15 min, repair 90 s, crew beat 15 s, max gap 39 min):
///
/// - SPRING_RUNOFF washes the shore paths, SUMMER_PRESSURE builds under
///   the summit vent, AUTUMN_OVERFLOW sends the cycle's tongue down the
///   overflow flank, WINTER_CRUST crusts it and recovers — 2 pieces per
///   season, so every season boundary is a major change on a predictable
///   6-minute work cadence (within the 30-minute target), and the season
///   clock progresses on elapsed alone — a quiet cycle with no front is
///   the norm and nothing ever requires a front to finish.
/// - The channels are the small deterministic renewal set (TONGUE_EAST,
///   TONGUE_SOUTH, TONGUE_WEST — wire `renewed_module`, deterministic by
///   cycle); on wrap the ending cycle's channel cools into ONE durable
///   basalt shelf (`last_shelf`) — bounded, no hard reset, no infinite
///   land growth.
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
        // source), the shore paths (runoff/ash), the overflow flank (the
        // fixed rill the cycle's tongue overflows down — the tongue
        // itself rotates through `renewal_modules`) and the harbor (the
        // socket the storm closes). Never renamed or extended across
        // cycles. The whole island is open to weather — there is no
        // sheltered staging bay (unlike CYBER's WORK_DECK / GARDEN's
        // fork + shrine).
        bays: &["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
        // One home socket per stage (parallel to `stages`): runoff washes
        // the shore paths, pressure builds at the vent, the tongue
        // overflows down the flank, and the crust forms where it
        // overflowed. The harbor has no work stage — the storm acts on
        // it ([`LandmarkProfile::peak_repair_bay`]).
        stage_bays: &[
            "SHORE_PATH",
            "SUMMIT_VENT",
            "OVERFLOW_FLANK",
            "OVERFLOW_FLANK",
        ],
        // Everything is open to weather on the island.
        exposed_bays: &["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"],
        // The small deterministic channel set — the cycle's active tongue
        // (wire `renewed_module`, deterministic by cycle: 1–2 EAST, 3
        // SOUTH, 4 WEST, cycling). On wrap the ending cycle's channel
        // cools into the one durable shelf.
        renewal_modules: &["TONGUE_EAST", "TONGUE_SOUTH", "TONGUE_WEST"],
    }
}

/// Theme-policy seam (worm#174, epic H rollout): which themes have an
/// activated landmark profile. CYBER is the first leaf, GARDEN the
/// second (worm#184, epic J leaf 3 — slow branch growth separated from
/// the builders' work) and VOLCANO the third (worm#187, epic K leaf 2 —
/// four seasons independent of short weather fronts); the other profiles
/// (… — e.g. MATRIX/ARCTIC/DUSK) slot in here as their leaves land —
/// everything else returns `None`, which the world wiring renders as an
/// absent (`null`) `living.landmark`. The profile name must stay in sync
/// with the theme name: `World::from_checkpoint` validates a loaded
/// block against this seam and drops a mismatch (non-destructive
/// regenesis next tick).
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

/// worm#177 work item 1 — the module renewed in place when a cycle renews:
/// one wing or roof module per cycle, deterministic from the cycle number
/// (`cycle 1` is the initial build; the first renewal is cycle 2). The
/// fixed skyline envelope persists (completed core + scar carried), so a
/// renewal renews one module rather than re-grounding the site. Falls back
/// to the first module for a defensive read on an empty list.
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
/// `seam:<cycle>:<revision>` is checkpoint-stable like the scar id, so a
/// cleared storm leaves *a specific brace at a specific seam* — never a
/// random new floor.
pub fn repair_seam_id(cycle: u64, revision: u64) -> String {
    format!("seam:{}:{}", cycle, revision)
}

/// worm#177: HURRICANE strips one unfinished panel for reinstallation.
/// Regresses at most `PANEL_WORK` units of *in-progress* stage work — the
/// progress inside the current unfinished piece — so completed pieces (the
/// "completed floors") are never un-completed and the monotonic `pieces`
/// counter stays consistent (the strip never crosses a piece boundary
/// downward). The stripped units are reinstalled as work resumes (bounded
/// redelivery, not lost progress). A no-op when the current piece has no
/// progress yet (nothing unfinished to strip).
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
/// `revision` makes the id unique and stable). worm#177: the scar is the
/// durable **brace** a cleared front leaves — it names the affected bay and
/// the repair seam, so a later visit (I4) recognises the same brace after
/// reload instead of seeing a random new floor.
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
/// cycle wrap — the ending cycle's channel (tongue), now basalt. Latest
/// wins and exactly one is retained: the island's land story is bounded
/// (no infinite land growth), the shelf is never hard-reset (the
/// completed core, scar and counters carry on), and the id is
/// deterministic + checkpoint-stable like the scar's. Additive
/// `serde(default)` on the state: pre-#187 blocks parse `None` and
/// CYBER/GARDEN never set it, so [`LANDMARK_VERSION`] stays 2.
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
/// ASHFALL/LAVARAIN) queued once per front id and charged as elapsed before
/// stage work resumes. `ms_done <= PREP_WORK * WORK_DEN`; the step never
/// stacks (a second prep front while one is pending does not restart it) and
/// is routine overhead — it bumps no revision and leaves no scar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrepState {
    /// Elapsed ms charged to this step so far (`<= prep target ms`).
    pub ms_done: u64,
    /// Which front queued the step (provenance + thaw-vs-clean display).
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
    /// worm#177: bounded prep step in flight (`Some` while a thaw/clean
    /// step is charging; `None` when no step is pending). Rides the same
    /// checkpoint as the rest of the state, so a reload during a prep step
    /// resumes it exactly (no restart, no double charge).
    #[serde(default)]
    pub prep: Option<PrepState>,
    /// The one durable scar (latest; retained across renewals).
    pub last_scar: Option<Scar>,
    /// worm#184 (J3) GARDEN: the festival marked this site's lantern
    /// dedication — a PETALS front observed while the dedication was under
    /// work. Durable like the scar: renewal never clears it, and the
    /// dedication completes without any weather (the mark is a celebration,
    /// never a gate). Additive serde-default: pre-#184 blocks parse false
    /// and CYBER never sets it.
    #[serde(default)]
    pub dedication_marked: bool,
    /// worm#187 (K2) VOLCANO: the one previous cooled shelf retained on
    /// cycle wrap — the ending cycle's channel (tongue), now basalt.
    /// Latest wins, exactly one retained: bounded state, no hard reset,
    /// no infinite land growth. Additive serde-default: pre-#187 blocks
    /// parse `None` and CYBER/GARDEN never set it. K3 (worm#189) reads
    /// it with the wire `renewed_module` (the current channel) to
    /// reconstruct the island's land story from the snapshot alone.
    #[serde(default)]
    pub last_shelf: Option<Shelf>,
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
        prep: None,
        last_scar: None,
        dedication_marked: false,
        last_shelf: None,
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

    // worm#177 front effects — explicit simulated overlap only, idempotent
    // per front id, applied before base work for this window.
    //
    // `was_working` gates every effect so the quiet occupied hold is never
    // interrupted and an in-flight repair does not stack. The affected bay
    // is the bay under construction when the front hit (read before any
    // phase change), and is published on the repair/scar so a cleared front
    // leaves a *specific brace at a specific seam*, not a random new floor.
    //
    // - HURRICANE strips one unfinished panel (capped; completed pieces are
    //   never un-completed) before the peak repair diverts the window.
    // - A prep step (SNOW thaw / ASHFALL-LAVARAIN clean; GARDEN: snow LOAD)
    //   is queued once and never stacked; it charges as elapsed before
    //   stage work resumes.
    // - A shield front (ASHFALL/LAVARAIN) shields exposed work for the whole
    //   window (per-window, id-independent); the queued clean step charges
    //   only once the shield clears ("shield exposed work then clean").
    //
    // worm#184 (J3): every consequence above is profile-owned — the
    // activated profile decides what each front does (GARDEN maps
    // HURRICANE/ASHFALL/LAVARAIN to neutral; see
    // [`LandmarkProfile::stage_effect`] and friends).
    let was_working = s.phase == Phase::Working;
    let shielded = front.map_or(false, |f| profile.shields_front(f.weather));
    if let Some(f) = front {
        if !s.applied_fronts.contains(&f.id) {
            if was_working {
                if profile.strips_panel_front(f.weather) {
                    strip_unfinished_panel(&mut s, profile);
                }
                // The prep kind is profile-owned (CYBER: THAW/CLEAN;
                // GARDEN: LOAD — snow loads the supports). The state
                // carries the weather; the wire derives the kind from the
                // activated profile.
                if s.prep.is_none() && profile.prep_for(f.weather).is_some() {
                    s.prep = Some(PrepState {
                        ms_done: 0,
                        weather: f.weather,
                    });
                }
                // Peak fronts damage active work; the quiet hold is not
                // interrupted and an in-flight repair does not stack. The
                // repair names the affected bay (the crane parks on it).
                // worm#187 (K2): the repair bay is profile-owned —
                // VOLCANO's storm repairs the harbor (the storm closes
                // it, the repair reopens it, the scar names HARBOR);
                // CYBER/GARDEN keep the stage's home bay (their snapshots
                // are unchanged by construction).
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
                // ASHFALL/LAVARAIN; GARDEN maps both to neutral) shields
                // exposed work — the whole window is consumed with no stage
                // work and no prep charge (bounded by the window cap).
                // Exposed work resumes, and any queued prep charges, once
                // it clears.
                if shielded {
                    break;
                }
                // worm#184 (J3): the stage-keyed effect is profile-owned.
                // HOLD (GARDEN: WETFOG over the high crossing) consumes the
                // window with no work and no prep charge — bounded, never
                // a completion gate. MARK (GARDEN: PETALS over a ready
                // dedication) sets the durable celebration mark; work
                // proceeds at the base rate alongside it (a celebration,
                // never a gate).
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
                // `num` units per `WORK_DEN * den` ms with the integer carry
                // threading both factors (worm#177: RAIN slows GLAZING,
                // WETFOG puts BRIDGE_LIFT on a guide line; worm#184: RAIN
                // encourages the GARDEN bough 2× and slows its joinery).
                // num = 1 reproduces the worm#177 formula exactly (CYBER
                // snapshots unchanged). The remainder stays bounded
                // (< WORK_DEN * SLOW_DEN) across rate changes.
                let StageEffect::Rate { num, den } = rate else {
                    unreachable!("Hold broke above; MarkDedication normalized above")
                };
                let num_stage = num.max(1);
                let d = WORK_DEN.saturating_mul(den.max(1));
                // worm#274: sparse-material acceleration — while the site is
                // sparse (fewer than EARLY_BAND_PIECES durable pieces) deliver
                // work at EARLY_RATE_NUM units per WORK_DEN ms so the first
                // visible pieces land inside a ~30-60 s observation window.
                // The band accelerates the UNMODIFIED baseline rate only: it
                // applies when the stage effect is the plain Rate{1,1} — i.e.
                // no front, or a front that maps to neutral for this stage
                // (so "neutral == calm" stays exactly true). It NEVER scales a
                // rate-modifying front: that front owns the rate, and scaling a
                // slowdown's num would corrupt it (RAIN over joinery is
                // num:1 den:2 — at the band's 4× that would be a 2× *speedup*,
                // inverting the weather effect). A promoting front (num>1) is
                // already faster than base and needs no band.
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
                    // EARLY_BAND_PIECES-th piece: deliver the units up to that
                    // boundary, then resume at base rate. `u_band` is a pure
                    // function of state (completed stage targets are multiples
                    // of piece_work, so total mod piece_work == stage_work mod
                    // piece_work), which keeps delivery associative across
                    // chunk sizes — the split point never depends on how the
                    // window was sliced.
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
                    // front leaves — plus a major change. The scar names the
                    // affected bay and the deterministic repair seam, so a
                    // later visit recognises the same brace after reload.
                    // In-flight stage work is untouched (separation of
                    // transient repair from irreversible completed work).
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
                // interrupt it (the was_working gate above), so a hold always
                // runs to completion ("calm weather clears holds"). Renewal
                // preserves the completed core (pieces, revision, scar).
                let need = profile.hold_ms - s.hold_elapsed_ms;
                let take = need.min(ms);
                s.hold_elapsed_ms += take;
                ms -= take;
                if s.hold_elapsed_ms >= profile.hold_ms {
                    // worm#187 (K2): on wrap the ending cycle's channel
                    // cools into ONE durable basalt shelf (VOLCANO; the
                    // island retains exactly one previous cooled shelf —
                    // bounded, no hard reset, no infinite land growth).
                    // CYBER/GARDEN never set it (retains_shelf is false).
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
/// *durable change* (a revision bump) — the exact landing point [`advance`]
/// would reach, computed without delivering work. It mirrors the reducer's
/// delivery arithmetic (base rate, no front), so advancing by exactly this
/// amount lands the next change and stops there — never overshooting into the
/// following stage. Returns the ms until: a stage completion (Working), the
/// repair completion + scar (Repairing), or the renewal (Holding).
///
/// Assumes no active front (the force seam requires this): Hold/Shield effects
/// consume the window with no work, so a landing under a front is not a fixed
/// ms. Pure — no clock, no RNG; the caller owns the advance.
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
                // the EARLY_BAND_PIECES-th piece exactly), then the remainder at
                // the base rate. Piece boundaries in between never bump the
                // revision, so the next durable change is the stage completion.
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
            bays: &["BAY"],
            stage_bays: &["BAY"],
            exposed_bays: &["BAY"],
            renewal_modules: &["MOD"],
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
        // worm#274: the sparse-material early-cadence band (pieces < 3 at 4×
        // rate) lands the first three pieces every 45 s; the cadence then
        // settles to the profile's base rate (one piece per 3 min). Vectors
        // are cumulative elapsed (ms).
        let mut s = genesis();
        // 45 s — the FIRST visible piece lands inside the ~30–60 s window
        // (worm#274 acceptance): one FOUNDATION piece at the band rate.
        s = adv(&s, 45_000);
        assert_eq!((s.stage_work, s.pieces), (720, 1));
        // 90 s — FOUNDATION done: revision 1, CORES, pieces 2.
        s = adv(&s, 45_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 0, 2, 1));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:1:stage");
        // 135 s — the band's third piece (CORES first piece); the band ends here.
        s = adv(&s, 45_000);
        assert_eq!((s.stage_work, s.pieces), (720, 3));
        // 315 s — CORES done (base rate now): revision 2, BRIDGE_LIFT, pieces 4.
        s = adv(&s, 180_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (2, 0, 4, 2));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:2:stage");
        // 495 s — BRIDGE_LIFT done: revision 3, GLAZING, pieces 5.
        s = adv(&s, 180_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (3, 0, 5, 3));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:3:stage");
        // 855 s — GLAZING done: revision 4, CROWN_TEST, pieces 7.
        s = adv(&s, 360_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (4, 0, 7, 4));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:4:stage");
        // 1035 s — CROWN_TEST done: cycle complete → quiet hold, pieces 8,
        // rev 5 (5 stage completions). The band pulled the cycle in from
        // 24 min to 17.25 min.
        s = adv(&s, 180_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage_work, s.pieces, s.revision),
            (Phase::Holding, 1, 720, 8, 5)
        );
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:5:stage");
        // 1935 s — hold ends (15 min) → renewal: cycle 2, rev 6, core preserved.
        s = adv(&s, 900_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage, s.stage_work, s.hold_elapsed_ms),
            (Phase::Working, 2, 0, 0, 0)
        );
        assert_eq!((s.pieces, s.revision), (8, 6));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:2:6:renewal");
        // Piece cadence check (worm#274): the first three pieces land every
        // 45 s inside the sparse band; the fourth settles to the base 3 min.
        assert_eq!(adv(&genesis(), 45_000).pieces, 1); // first piece @ 45 s
        assert_eq!(adv(&genesis(), 135_000).pieces, 3); // band: 3 pieces by 135 s
        assert_eq!(adv(&genesis(), 315_000).pieces, 4); // base cadence resumes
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

        // Sub-cap round number spanning stage boundaries into the quiet hold.
        // worm#274: the banded first cycle completes at 1_035_000 ms and the
        // renewal lands at 1_935_000 ms, so 1_900_000 sits inside the hold
        // (and stays < the 2_340_000 cap) — the same "just short of renewal"
        // window the base cadence occupied at 2_300_000.
        let total = 1_900_000u64;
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
        // 1_900_000 ms < renewal point (1_935_000): cycle complete, hold in progress.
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
        // The front triggered exactly one bounded repair (rev 1), then the
        // storm's plain-rate mapping let worm#274's sparse band accelerate the
        // early stages — Foundation, Cores and Bridge-lift completed (rev 2-4)
        // — with no duplicate damage. The band is baseline-rate-gated; a Storm
        // maps to the plain Rate{1,1} for these stages, so it applies here.
        assert_eq!(big.revision, 4);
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
        // worm#274: the cap is sized for the *base* cycle (2_340_000 ms), but
        // the banded first cycle renews at 1_935_000 ms, so one capped advance
        // from genesis = one banded cycle + hold + a 405_000 ms overshoot into
        // cycle 2 (FOUNDATION done, 180 into CORES). Still bounded, no stranding.
        assert_eq!(
            (one.phase, one.cycle, one.stage, one.pieces, one.revision),
            (Phase::Working, 2, 1, 10, 7)
        );
        // Repeated capped advances compose deterministically (3 cycles).
        let mut s = genesis();
        for _ in 0..3 {
            s = adv(&s, cap.saturating_mul(1_000));
        }
        // Each capped advance ends 405_000 ms into the next cycle, so cycle 4's
        // FOUNDATION is already done: 26 pieces / 19 revisions (not 24 / 18).
        assert_eq!((s.cycle, s.pieces, s.revision), (4, 26, 19));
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
        // worm#274: the storm maps to the plain rate for these stages, so the
        // sparse band accelerates cycle 1 (17.25 min instead of 24). With the
        // 90 s repair first, the capped 39-min window now also fits the hold
        // and the renewal — bounded, and never strands.
        let s = advf(&genesis(), u64::MAX / 2, peak(9));
        assert_eq!(s.revision, 7); // repair + 5 stages + renewal
        assert_eq!(s.pieces, 9);
        assert_eq!(s.cycle, 2);
        assert_eq!(s.phase, Phase::Working);
        assert!(s.hold_elapsed_ms <= profile().hold_ms);
        assert_eq!(s.last_scar.as_ref().unwrap().id, "scar:1:1");
        // Progress resumes on the next window (no stranding): still cycle 2,
        // the band-free base rate carrying on through GLAZING.
        let s2 = adv(&s, profile().hold_ms - s.hold_elapsed_ms);
        assert_eq!((s2.phase, s2.cycle), (Phase::Working, 2));
        // A second storm in the new cycle damages again → replaces the scar.
        let s3 = advf(&s2, 30_000, peak(10));
        assert_eq!(s3.phase, Phase::Repairing);
        let s3 = adv(&s3, 60_000); // repair finishes (360 units total)
        assert_eq!(s3.phase, Phase::Working);
        // s2 carried the revision to 10 (FOUNDATION / CORES / BRIDGE_LIFT on
        // top of s's 7); this repair → 11, in cycle 2.
        assert_eq!(s3.last_scar.as_ref().unwrap().id, "scar:2:11");
    }

    #[test]
    fn repair_freezes_but_never_erases_inflight_work() {
        // worm#274: 25 s at the sparse-band rate delivers 400 units (the base
        // cadence needed 100 s for the same 400); the site is still sparse.
        let s = adv(&genesis(), 25_000); // 400 units into Foundation
        assert_eq!(s.stage_work, 400);
        let s = advf(&s, 90_000, peak(4)); // repair consumes the window
        assert_eq!(s.phase, Phase::Working);
        assert_eq!(s.stage_work, 400, "stage work frozen across repair");
        assert_eq!(s.pieces, 0);
        // Work resumes exactly where it left off (carry intact).
        let s = adv(&s, 20_000); // band rate: +320 units → 720 = first piece boundary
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
        // worm#274: the banded first cycle renews at 1_935_000 ms, so the
        // 2_340_000 cap now carries 405_000 ms past it — the final state sits
        // 405_000 ms into cycle 51 (FOUNDATION done: +2 pieces, +1 revision).
        // The bound itself (O(1) state, no growth with cycle count) is unchanged.
        assert_eq!((s.cycle, s.pieces, s.revision), (51, 402, 301));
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
    fn profile_seam_activates_the_activated_profiles() {
        assert_eq!(landmark_profile_for("CYBER").map(|p| p.name), Some("CYBER"));
        // worm#184 (epic J leaf 3): GARDEN activates at the same seam.
        assert_eq!(landmark_profile_for("GARDEN").map(|p| p.name), Some("GARDEN"));
        // worm#187 (epic K leaf 2): VOLCANO activates at the same seam.
        assert_eq!(landmark_profile_for("VOLCANO").map(|p| p.name), Some("VOLCANO"));
        // The seam stays closed for every other theme until its leaf lands.
        for theme in ["MATRIX", "ARCTIC", "DUSK", "christmas", ""] {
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

    // -- worm#177: weather → one named work bay -------------------------------

    fn fr(id: u64, weather: FrontWeather) -> FrontSignal {
        FrontSignal { id, weather }
    }

    /// Advance a calm genesis to the start of `stage` (stage_work 0). Used to
    /// place a front over a specific construction stage. worm#274: the early
    /// cadence band changes the *timing* of the early stages, so the helper
    /// walks stage by stage with [`ms_to_next_change`] (band-aware, lands
    /// exactly on each stage boundary) instead of one base-rate jump — the
    /// landing state (stage, stage_work 0, cumulative pieces, revision) is
    /// unchanged; only the elapsed time to get there differs.
    fn to_stage(stage: usize) -> LandmarkState {
        let p = profile();
        let mut s = genesis();
        let mut guard = 0;
        while s.stage < stage {
            assert!(guard < 64, "helper: runaway advancing to stage {stage}");
            s = adv(&s, super::ms_to_next_change(&s, &p));
            guard += 1;
        }
        assert_eq!(s.stage, stage, "helper: reached stage {stage}");
        assert_eq!(s.stage_work, 0, "helper: landed on a stage boundary");
        s
    }

    #[test]
    fn rain_slows_glazing_and_only_glazing() {
        // RAIN over GLAZING: exactly half rate (work item 2).
        let glazing = to_stage(3);
        let clear = adv(&glazing, 60_000);
        let rain = advf(&glazing, 60_000, fr(1, FrontWeather::Rain));
        assert_eq!(clear.stage_work, 240, "calm: 60 s = 240 units");
        assert_eq!(rain.stage_work, 120, "RAIN halves the glazing rate");
        assert_eq!(
            rain.revision, clear.revision,
            "a rate modifier is not a major change"
        );
        // RAIN over a non-glazing stage: no effect (matches calm).
        let found_clear = adv(&genesis(), 60_000);
        let found_rain = advf(&genesis(), 60_000, fr(1, FrontWeather::Rain));
        assert_eq!(found_rain.stage_work, found_clear.stage_work);
        // After the front clears, the glazing rate recovers to full.
        let after = adv(&rain, 60_000);
        assert_eq!(after.stage_work, 360, "full rate resumes after the front");
    }

    #[test]
    fn wetfog_guides_bridge_lift_and_only_bridge_lift() {
        // WETFOG over BRIDGE_LIFT: lifting on a guide line — half rate.
        let lift = to_stage(2);
        let clear = adv(&lift, 60_000);
        let fog = advf(&lift, 60_000, fr(1, FrontWeather::Wetfog));
        assert_eq!(clear.stage_work, 240);
        assert_eq!(fog.stage_work, 120, "WETFOG halves the lift rate");
        // Guide-line mode is published for the renderer (work item 2).
        assert!(FrontWeather::Wetfog.guides_lift_over("BRIDGE_LIFT"));
        assert!(!FrontWeather::Wetfog.guides_lift_over("GLAZING"));
        // WETFOG over a non-lift stage: no effect.
        let found_clear = adv(&genesis(), 60_000);
        let found_fog = advf(&genesis(), 60_000, fr(1, FrontWeather::Wetfog));
        assert_eq!(found_fog.stage_work, found_clear.stage_work);
    }

    #[test]
    fn snow_thaw_prep_is_bounded_and_never_stacks() {
        // SNOW queues a bounded thaw step (PREP_WORK = 30 s) that charges as
        // elapsed before stage work resumes; it never stacks.
        assert_eq!(profile().prep_target_ms(), 30_000, "thaw step = 30 s");
        // A short SNOW window charges the prep partway (work delayed).
        let s = advf(&genesis(), 10_000, fr(1, FrontWeather::Snow));
        assert_eq!(s.stage_work, 0, "prep delays all stage work");
        assert_eq!(s.prep.as_ref().unwrap().ms_done, 10_000);
        // A second, different SNOW id while the prep is pending does NOT
        // restart it — the step threads forward (never stacked).
        let s2 = advf(&s, 10_000, fr(2, FrontWeather::Snow));
        assert_eq!(s2.prep.as_ref().unwrap().ms_done, 20_000, "prep not restarted");
        // The prep completes and work resumes at full rate.
        let s3 = advf(&s2, 10_000, fr(2, FrontWeather::Snow)); // same id: no re-queue
        assert!(s3.prep.is_none(), "prep complete");
        assert_eq!(s3.stage_work, 0, "window fully consumed by the prep step");
        let s4 = adv(&s3, 60_000);
        // worm#274: the site is still sparse (pieces < 3), so work resumes at
        // the early-cadence band rate (4× base): 60 s = 960 units.
        assert_eq!(s4.stage_work, 960, "work resumes after the thaw step");
    }

    #[test]
    fn ashfall_and_lavarain_shield_exposed_work_then_clean() {
        // ASHFALL/LAVARAIN shield exposed work for the window, then a clean
        // step charges once the shield clears ("shield exposed work then clean").
        for weather in [FrontWeather::Ashfall, FrontWeather::Lavarain] {
            // During the shield front: no stage work, no prep charge.
            let s = advf(&genesis(), 60_000, fr(1, weather));
            assert_eq!(s.stage_work, 0, "{weather:?} shields all work");
            assert!(s.prep.is_some(), "{weather:?} queues a clean step");
            assert_eq!(
                s.prep.as_ref().unwrap().ms_done,
                0,
                "clean not charged while shielded"
            );
            // Once the shield clears, the clean step charges (30 s), then work.
            let s2 = adv(&s, 30_000);
            assert!(s2.prep.is_none(), "{weather:?} clean step complete");
            assert_eq!(s2.stage_work, 0, "clean step consumed the window");
            let s3 = adv(&s2, 60_000);
            // worm#274: still sparse (pieces < 3) → early-cadence band rate.
            assert_eq!(s3.stage_work, 960, "{weather:?} work resumes after clean");
        }
    }

    #[test]
    fn hurricane_strips_one_unfinished_panel_capped() {
        // HURRICANE strips at most PANEL_WORK of *in-progress* work; completed
        // pieces are never un-completed and the monotonic counter is intact.
        // worm#274: the setups advance at the sparse-band rate (4× base), so
        // the ms that deliver N units are `N * WORK_DEN / EARLY_RATE_NUM`.
        // Case 1: in-progress work below the cap → all of it stripped.
        let s = adv(&genesis(), 1000 * WORK_DEN / EARLY_RATE_NUM); // 1000 units: 1 piece + 280 in progress
        assert_eq!((s.stage_work, s.pieces), (1000, 1));
        let s2 = advf(&s, 1_000, fr(1, FrontWeather::Hurricane));
        assert_eq!(
            s2.stage_work, 720,
            "in-progress 280 stripped, completed piece kept"
        );
        assert_eq!(s2.pieces, 1, "completed piece never un-completed");
        assert_eq!(s2.phase, Phase::Repairing, "hurricane is a peak front");
        // Case 2: in-progress work above the cap → the strip is capped.
        let s = adv(&genesis(), 1400 * WORK_DEN / EARLY_RATE_NUM); // 1400 units: 1 piece + 680 in progress
        let s2 = advf(&s, 1_000, fr(1, FrontWeather::Hurricane));
        assert_eq!(s2.stage_work, 1400 - PANEL_WORK, "strip capped at PANEL_WORK");
        assert_eq!(s2.pieces, 1);
        // The stripped panel is reinstalled: after the bounded repair, work
        // resumes and re-delivers past the strip point (bounded redelivery).
        let s3 = adv(&s2, 90_000); // repair finishes
        assert_eq!(s3.phase, Phase::Working);
        // worm#274: measured inside FOUNDATION (the band completes it fast),
        // a short window re-delivers past the 1040 strip point.
        let s4 = adv(&s3, 10_000);
        assert!(
            s4.stage_work > 1400 - PANEL_WORK,
            "stripped panel reinstalled"
        );
    }

    #[test]
    fn storm_mid_lift_names_the_bridge_span_bay() {
        // A storm mid-lift parks the crane on the bridge span: the repair (and
        // the scar it leaves) names BRIDGE_SPAN — the affected bay (item 1).
        let lift = to_stage(2); // BRIDGE_LIFT
        let s = adv(&lift, 100_000); // 400 units into the lift
        assert_eq!((s.stage, s.stage_work), (2, 400));
        let s2 = advf(&s, 90_000, fr(1, FrontWeather::Storm)); // repair completes
        assert_eq!(s2.phase, Phase::Working);
        let scar = s2.last_scar.as_ref().unwrap();
        assert_eq!(scar.bay, "BRIDGE_SPAN", "storm mid-lift isolates the span");
        assert_eq!(scar.seam, repair_seam_id(1, scar.revision), "deterministic seam");
        assert_eq!(scar.weather, FrontWeather::Storm);
        // The repair froze the lift work (never erased it).
        assert_eq!(s2.stage_work, 400, "lift work frozen across the repair");
    }

    #[test]
    fn cleared_storm_brace_is_specific_and_survives_reload() {
        // A cleared storm leaves a *specific* brace (named bay + deterministic
        // seam), not a random new floor — and it survives a reload unchanged.
        let s = advf(&genesis(), 90_000, fr(1, FrontWeather::Storm));
        assert_eq!(s.phase, Phase::Working);
        let scar = s.last_scar.as_ref().unwrap();
        assert_eq!(scar.bay, "CORE_WEST", "genesis stage home bay");
        assert_eq!(scar.seam, "seam:1:1");
        // Reload (checkpoint round-trip): the brace is byte-identical — a later
        // visit recognises the same brace.
        let blob = json(&s);
        let back: LandmarkState = serde_json::from_str(&blob).unwrap();
        assert_eq!(back.last_scar, s.last_scar, "brace survives reload");
        assert_eq!(json(&back), blob, "reload is byte-stable");
        // A second storm at a different stage names a different (still
        // specific) bay — the brace is deterministic, not random.
        let lift = to_stage(2);
        let s2 = advf(&lift, 90_000, fr(2, FrontWeather::Storm));
        let scar2 = s2.last_scar.as_ref().unwrap();
        assert_eq!(scar2.bay, "BRIDGE_SPAN");
        assert_ne!(scar2.bay, scar.bay, "different stage → different named bay");
    }

    #[test]
    fn a_front_ending_between_polls_applies_once() {
        // A front observed in exactly one window (it ends between polls)
        // applies its consequence once; the next calm window is plain work.
        let s = advf(&genesis(), 10_000, fr(1, FrontWeather::Storm));
        assert_eq!(s.phase, Phase::Repairing, "storm damage captured once");
        assert_eq!(s.repair.as_ref().unwrap().work, 40, "10 s = 40 repair units");
        // Calm after: the repair completes, no second damage from the same id.
        let s2 = adv(&s, 90_000);
        assert_eq!(s2.phase, Phase::Working);
        assert_eq!(s2.revision, 1, "exactly one repair bump");
        assert!(s2.last_scar.is_some());
        // The repair finished with 10 s of leftover window, which already
        // resumed work; worm#274: the site is still sparse, so that residual
        // runs at the band rate (10 s = 160 units, not 40).
        assert_eq!(s2.stage_work, 160, "repair-completion residual resumed work");
        let s3 = adv(&s2, 60_000);
        // The next calm window adds a full band-rate 960 on top (160 + 960).
        assert_eq!(s3.stage_work, 1120, "plain work resumes at the band rate");
    }

    #[test]
    fn reload_during_repair_resumes_exactly() {
        // Reload mid-repair (checkpoint round-trip): the repair resumes from
        // its exact progress — no restart, no double charge.
        let s = advf(&genesis(), 30_000, fr(1, FrontWeather::Storm));
        assert_eq!(s.phase, Phase::Repairing);
        assert_eq!(s.repair.as_ref().unwrap().work, 120);
        let blob = json(&s);
        let back: LandmarkState = serde_json::from_str(&blob).unwrap();
        assert_eq!(json(&back), blob, "mid-repair state is checkpoint-stable");
        // Resumed repair == the uninterrupted repair.
        let resumed = adv(&back, 60_000);
        let direct = adv(&s, 60_000);
        assert_eq!(
            json(&resumed),
            json(&direct),
            "reload during repair resumes exactly"
        );
        assert_eq!(resumed.phase, Phase::Working);
        assert_eq!(resumed.revision, 1);
    }

    #[test]
    fn prep_steps_are_routine_no_revision_no_scar() {
        // Thaw/clean prep is bounded overhead: it never bumps the revision and
        // never leaves a scar (only peak-front repairs do).
        let s0 = genesis();
        assert_eq!(s0.revision, 0);
        let s = advf(&s0, 30_000, fr(1, FrontWeather::Snow)); // thaw completes
        assert!(s.prep.is_none());
        assert_eq!(s.revision, 0, "prep bumps no revision");
        assert!(s.last_scar.is_none(), "prep leaves no scar");
        assert!(s.last_change.is_none(), "prep is not a major change");
        // Ashfall clean (after the shield) is likewise routine.
        let s2 = advf(&s0, 60_000, fr(2, FrontWeather::Ashfall)); // shield window
        let s3 = adv(&s2, 30_000); // clean completes
        assert_eq!(s3.revision, 0, "clean bumps no revision");
        assert!(s3.last_scar.is_none());
    }

    #[test]
    fn petals_is_harmless_and_unknown_fronts_fail_safe() {
        // PETALS is harmless: identical progress to a calm control, no repair,
        // no prep, no scar.
        let clear = adv(&genesis(), 60_000);
        let petals = advf(&genesis(), 60_000, fr(1, FrontWeather::Petals));
        assert_eq!(petals.stage_work, clear.stage_work, "PETALS does not slow work");
        assert!(petals.repair.is_none() && petals.prep.is_none() && petals.last_scar.is_none());
        // Unknown / browser-only wire values translate to no signal (fail-safe):
        // no synthetic server front is ever invented for them.
        for unknown in ["SUNSHINE", "FOG", "EERIE", "EMBERFALL", "FIREFLIES", ""] {
            assert!(
                front_signal_of(unknown, 1).is_none(),
                "{unknown:?} must not synthesize a server front"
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

    #[test]
    fn every_server_front_versus_clear_during_and_after() {
        // worm#177 acceptance: table-test every production front against a calm
        // control at equal elapsed time — during the front and after it clears.
        let win = 60_000u64;
        let calm = adv(&genesis(), win);
        // (weather, expected consequence class at the FOUNDATION stage).
        let table: &[(FrontWeather, &str)] = &[
            (FrontWeather::Rain, "off-stage"),      // slows GLAZING only
            (FrontWeather::Snow, "prep"),           // thaw step
            (FrontWeather::Snowstorm, "repair"),    // peak + thaw
            (FrontWeather::Storm, "repair"),        // peak
            (FrontWeather::Hurricane, "repair"),    // peak + strip (no-op at 0)
            (FrontWeather::Petals, "harmless"),     // harmless
            (FrontWeather::Ashfall, "shield"),      // shield + clean
            (FrontWeather::Wetfog, "off-stage"),    // guides BRIDGE_LIFT only
            (FrontWeather::Lavarain, "shield"),     // shield + clean
        ];
        for (weather, class) in table {
            let s = advf(&genesis(), win, fr(100, *weather));
            match *class {
                "harmless" | "off-stage" => {
                    assert_eq!(s.stage_work, calm.stage_work, "{weather:?}");
                    assert!(s.repair.is_none() && s.prep.is_none() && s.last_scar.is_none());
                }
                "prep" => {
                    assert!(
                        s.stage_work < calm.stage_work,
                        "{weather:?} prep delays work"
                    );
                }
                "repair" => {
                    assert_eq!(s.phase, Phase::Repairing, "{weather:?} damages work");
                }
                "shield" => {
                    assert_eq!(s.stage_work, 0, "{weather:?} shields work");
                    assert!(s.prep.is_some(), "{weather:?} queues a clean step");
                }
                _ => unreachable!(),
            }
            // After the front clears, work resumes — no permanent stall, and
            // stage work never regresses below the during-front value.
            // worm#274: the resumed (calm) window is band-accelerated and can
            // carry an early stage past a piece boundary (stage_work resets but
            // pieces advance), so progress is pieces-advanced OR work-advanced.
            let after = adv(&s, win);
            assert!(
                after.pieces > s.pieces || after.stage_work >= s.stage_work,
                "{weather:?} work never regresses after the front"
            );
        }
    }

    #[test]
    fn rate_modifier_keeps_chunk_invariance() {
        // The half-rate denominator threads the same integer carry: a RAIN
        // front over GLAZING delivered in one large vs many small advances is
        // byte-identical (work delivery stays associative under rate changes).
        let glazing = to_stage(3);
        let rain = fr(1, FrontWeather::Rain);
        let big = advf(&glazing, 123_457, rain);
        let mut small = glazing;
        for _ in 0..7 {
            small = advf(&small, 17_636, rain); // 7 × 17_636 = 123_452
        }
        small = advf(&small, 5, rain); // + 5 = 123_457
        assert_eq!(
            json(&big),
            json(&small),
            "rate-modified delivery must stay chunk-invariant"
        );
    }

    // -- worm#184 (J3): the GARDEN profile — slow branch growth --------------

    fn gprofile() -> LandmarkProfile {
        garden_profile()
    }

    fn ggenesis() -> LandmarkState {
        super::genesis(&gprofile(), "GARDEN", 1337)
    }

    fn advg(s: &LandmarkState, ms: u64) -> LandmarkState {
        super::advance(s, &gprofile(), ms, None)
    }

    fn advgf(s: &LandmarkState, ms: u64, front: FrontSignal) -> LandmarkState {
        super::advance(s, &gprofile(), ms, Some(front))
    }

    /// Advance a calm GARDEN genesis to the start of `stage` (stage_work 0).
    /// worm#274: band-aware stage-by-stage walk via [`ms_to_next_change`]
    /// (same rationale as the CYBER `to_stage` helper — the landing state is
    /// unchanged, only the elapsed time to get there differs).
    fn to_gstage(stage: usize) -> LandmarkState {
        let p = gprofile();
        let mut s = ggenesis();
        let mut guard = 0;
        while s.stage < stage {
            assert!(guard < 64, "helper: runaway advancing to stage {stage}");
            s = advg(&s, super::ms_to_next_change(&s, &p));
            guard += 1;
        }
        assert_eq!(s.stage, stage, "helper: reached stage {stage}");
        assert_eq!(s.stage_work, 0, "helper: landed on a stage boundary");
        s
    }

    #[test]
    fn garden_profile_contract_and_pacing() {
        // The seam activates GARDEN at the same place CYBER landed (J3).
        let p = gprofile();
        assert_eq!(p.name, "GARDEN");
        // Stage order is the contract for J4/J5: biological readiness
        // (BOUGH) leads, craft follows, the festival dedication closes.
        let names: Vec<&str> = p.stages.iter().map(|s| s.name).collect();
        assert_eq!(
            names,
            vec!["BOUGH", "CRADLE", "STAIR", "CROSSING", "ROOF", "DEDICATION"]
        );
        // Same measured envelope as CYBER v1 (documented pacing).
        assert_eq!(p.cycle_work_ms(), 1_440_000, "cycle = 24 min");
        assert_eq!(p.max_gap_ms(), 2_340_000, "cap = 39 min");
        assert_eq!(720 * WORK_DEN, 180_000, "one piece = 3 min");
        assert_eq!(p.hold_ms, 900_000, "hold = 15 min");
        assert_eq!(p.repair_work, 360, "repair = 90 s");
        assert_eq!(p.crew_activity_ms, 15_000);
        assert_eq!(p.prep_target_ms(), 30_000);
        // Stage/socket semantics: one stable named socket per stage; the
        // garden's fixed composition. The old cedar is permanent scenery,
        // never a work socket.
        assert_eq!(p.bays.len(), 6);
        assert_eq!(p.stage_bays.len(), p.stages.len());
        for bay in p.stage_bays.iter().chain(p.exposed_bays.iter()) {
            assert!(p.bays.contains(bay), "{bay} must be a named socket");
        }
        // Sheltered: the cradle fork and the lantern shrine; the rest (the
        // high crossing included) are open to weather.
        assert!(!p.is_exposed_bay("CRADLE_FORK"));
        assert!(!p.is_exposed_bay("LANTERN_SHRINE"));
        for exposed in ["SIDE_BOUGH", "LASHED_STAIR", "PLANK_CROSSING", "COPPER_ROOF"] {
            assert!(p.is_exposed_bay(exposed), "{exposed} is open to weather");
        }
        // Renewal renews ONE module per cycle — never the whole tree.
        assert_eq!(p.renewal_modules, &["SIDE_WALK", "FESTIVAL_LANTERN_ROUTE"]);
        assert_eq!(renewed_module(&p, 1), "SIDE_WALK"); // defensive read
        assert_eq!(renewed_module(&p, 2), "SIDE_WALK"); // first renewal
        assert_eq!(renewed_module(&p, 3), "FESTIVAL_LANTERN_ROUTE");
        assert_eq!(renewed_module(&p, 4), "SIDE_WALK"); // cycles back
        // Genesis contract (mirrors the CYBER one).
        let s = ggenesis();
        assert_eq!(s.version, LANDMARK_VERSION);
        assert_eq!(s.profile, "GARDEN");
        assert_eq!(s.site.site_id, "garden:1337");
        assert_eq!(s.phase, Phase::Working);
        assert!(!s.dedication_marked, "worm#184: the mark starts unset");
        assert!(s.last_scar.is_none());
        assert!(s.prep.is_none());
    }

    #[test]
    fn garden_early_mid_done_vectors() {
        // worm#274: the sparse-material early-cadence band (pieces < 3 at 4×
        // rate) lands the first three pieces every 45 s; the cadence then
        // settles to the base rate. Measured timeline (calm), cumulative ms:
        // BOUGH (2 pieces, band) → CRADLE (1 piece, band boundary) → STAIR →
        // CROSSING → ROOF (2) → DEDICATION = 8 pieces, cycle 17.25 min.
        let mut s = ggenesis();
        // 45 s — the FIRST visible piece (the bough's first installation)
        // lands inside the ~30–60 s window (worm#274 acceptance).
        s = advg(&s, 45_000);
        assert_eq!((s.stage_work, s.pieces), (720, 1));
        // 90 s — BOUGH done: the branch led; revision 1, CRADLE, pieces 2.
        s = advg(&s, 45_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 0, 2, 1));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:1:stage");
        // 135 s — CRADLE done exactly at the band boundary (its single piece
        // is the band's third): revision 2, STAIR, pieces 3; the band ends.
        s = advg(&s, 45_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (2, 0, 3, 2));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:2:stage");
        // 315 s — STAIR done (base rate now): revision 3, CROSSING, pieces 4.
        s = advg(&s, 180_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (3, 0, 4, 3));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:3:stage");
        // 495 s — CROSSING done: revision 4, ROOF, pieces 5.
        s = advg(&s, 180_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (4, 0, 5, 4));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:4:stage");
        // 855 s — ROOF done: revision 5, DEDICATION, pieces 7.
        s = advg(&s, 360_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (5, 0, 7, 5));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:5:stage");
        // 1035 s — DEDICATION done: cycle complete → quiet hold, pieces 8,
        // rev 6 (6 stage completions).
        s = advg(&s, 180_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage_work, s.pieces, s.revision),
            (Phase::Holding, 1, 720, 8, 6)
        );
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:6:stage");
        // 1935 s — hold ends (15 min) → renewal: cycle 2 restarts at BOUGH
        // (the new side bough), rev 7, the completed canopy preserved.
        s = advg(&s, 900_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage, s.stage_work, s.hold_elapsed_ms),
            (Phase::Working, 2, 0, 0, 0)
        );
        assert_eq!((s.pieces, s.revision), (8, 7));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:2:7:renewal");
        // Piece cadence check (worm#274): the first three pieces land every
        // 45 s inside the sparse band; the fourth settles to the base 3 min.
        assert_eq!(advg(&ggenesis(), 45_000).pieces, 1); // first piece @ 45 s
        assert_eq!(advg(&ggenesis(), 135_000).pieces, 3); // band: 3 pieces by 135 s
        assert_eq!(advg(&ggenesis(), 315_000).pieces, 4); // base cadence resumes
    }

    #[test]
    fn garden_structure_never_precedes_its_branch() {
        // The acceptance contract: no roof before support, no structure
        // ahead of its branch, no rollback of the trunk.
        let p = gprofile();
        // BOUGH (growth) is stage 0 — the branch always leads; every craft
        // and festival stage sits behind it.
        assert_eq!(p.stages[0].name, "BOUGH");
        assert_eq!(p.stages.last().unwrap().name, "DEDICATION");
        // Pieces installed at each stage start = the cumulative support
        // count: the bough (2) before the cradle, the cradle+stair (4)
        // before the crossing, the crossing (5) before the roof.
        let at_stage_start = |stage: usize| -> u64 {
            to_gstage(stage).pieces
        };
        assert_eq!(at_stage_start(0), 0);
        assert_eq!(at_stage_start(1), 2, "bough installed before the cradle");
        assert_eq!(at_stage_start(2), 3, "cradle before the stair");
        assert_eq!(at_stage_start(3), 4, "stair before the crossing");
        assert_eq!(at_stage_start(4), 5, "crossing (support) before the roof");
        assert_eq!(at_stage_start(5), 7, "roof before the dedication");
        // Renewal restarts at BOUGH (the branch leads again) and never
        // rolls the trunk back: pieces are monotonic across renewals.
        // worm#274: cycle 1 runs in the sparse band and is 405_000 ms shorter
        // than the base cycle (banded BOUGH+CRADLE), so a max_gap advance from
        // genesis would overshoot into cycle 2. Consume the banded cycle
        // explicitly; base-rate cycles then align one max_gap == one cycle.
        let mut s = ggenesis();
        let mut prev_pieces = 0;
        for advance in [p.max_gap_ms() - 405_000, p.max_gap_ms(), p.max_gap_ms()] {
            s = advg(&s, advance);
            assert_eq!(s.stage, 0, "renewal restarts at the bough");
            assert!(s.pieces >= prev_pieces, "no trunk rollback");
            prev_pieces = s.pieces;
        }
        assert_eq!((s.cycle, s.pieces, s.revision), (4, 24, 21));
    }

    #[test]
    fn garden_rain_encourages_growth_and_slows_joinery() {
        // RAIN over BOUGH: growth encouraged at 2× the base rate.
        // worm#274: the sparse band accelerates the *calm* baseline (a plain
        // Rate{1,1} stage effect), but a promoting front owns its own rate —
        // the band never scales it. So during the sparse phase a calm BOUGH
        // window (4× banded = 960) outpaces a RAIN window (2× base = 480);
        // RAIN's promotion is measured against the 240-unit base rate, not
        // the banded calm. Past the band (pieces >= 3) the calm baseline is
        // un-banded and RAIN's 2× is strictly faster again.
        let calm_bough = advg(&ggenesis(), 60_000);
        let rain_bough = advgf(&ggenesis(), 60_000, fr(1, FrontWeather::Rain));
        assert_eq!(calm_bough.stage_work, 960, "calm BOUGH is band-accelerated");
        assert_eq!(rain_bough.stage_work, 480, "RAIN doubles bough growth (2× base 240)");
        assert_eq!(
            rain_bough.revision, calm_bough.revision,
            "a rate modifier is not a major change"
        );
        // RAIN over the joinery stages: slowed to half rate. Stages 2-4 sit
        // past the sparse band (pieces >= 3), so calm and RAIN are both
        // band-free here. CRADLE (stage 1) is in the band — its calm baseline
        // is accelerated — so its slowdown is covered by the front table.
        for stage in [2, 3, 4] {
            let name = gprofile().stages[stage].name;
            let calm = advg(&to_gstage(stage), 60_000);
            let rain = advgf(&to_gstage(stage), 60_000, fr(1, FrontWeather::Rain));
            assert_eq!(calm.stage_work, 240, "{name} calm");
            assert_eq!(rain.stage_work, 120, "RAIN slows {name} joinery");
        }
        // RAIN over DEDICATION: neutral (the festival is not joinery).
        let calm_ded = advg(&to_gstage(5), 60_000);
        let rain_ded = advgf(&to_gstage(5), 60_000, fr(1, FrontWeather::Rain));
        assert_eq!(rain_ded.stage_work, calm_ded.stage_work);
        // After the front clears, work resumes (never a gate): the banded calm
        // carries BOUGH past its first piece, so progress advances.
        let after = advg(&rain_bough, 60_000);
        assert!(after.pieces > rain_bough.pieces, "work resumes after RAIN");
    }

    #[test]
    fn garden_wetfog_holds_the_high_crossing() {
        // WETFOG holds CROSSING (the high crossing): the window is consumed
        // with no work and no prep charge — bounded, never a gate.
        let crossing = to_gstage(3);
        let held = advgf(&crossing, 60_000, fr(1, FrontWeather::Wetfog));
        assert_eq!(held.stage_work, 0, "the crossing is held");
        assert_eq!(held.phase, Phase::Working, "a hold is not damage");
        assert!(held.prep.is_none(), "no prep charge during the hold");
        assert!(held.repair.is_none());
        assert_eq!(held.revision, crossing.revision, "a hold is not a major change");
        // Work resumes exactly when the front clears (no loss).
        let resumed = advg(&held, 60_000);
        assert_eq!(resumed.stage_work, 240, "work resumes after WETFOG");
        // A longer hold is still bounded: the window is consumed, then work.
        let long_hold = advgf(&crossing, 300_000, fr(1, FrontWeather::Wetfog));
        assert_eq!(long_hold.stage_work, 0);
        let after = advg(&long_hold, 60_000);
        assert_eq!(after.stage_work, 240, "bounded hold, then work");
        // WETFOG over any other stage: neutral (matches calm).
        for stage in [0, 1, 2, 4, 5] {
            let calm = advg(&to_gstage(stage), 60_000);
            let fog = advgf(&to_gstage(stage), 60_000, fr(1, FrontWeather::Wetfog));
            assert_eq!(
                fog.stage_work, calm.stage_work,
                "WETFOG is neutral outside the crossing"
            );
        }
    }

    #[test]
    fn garden_petals_marks_a_ready_dedication() {
        // PETALS over the DEDICATION under work: the durable festival mark,
        // with work proceeding at the base rate (a celebration, not a gate).
        let ded = to_gstage(5);
        let calm = advg(&ded, 60_000);
        let marked = advgf(&ded, 60_000, fr(1, FrontWeather::Petals));
        assert!(marked.dedication_marked, "PETALS marks a ready dedication");
        assert_eq!(marked.stage_work, calm.stage_work, "work proceeds");
        assert_eq!(marked.revision, ded.revision, "the mark is not a major change");
        assert!(marked.last_scar.is_none());
        // PETALS over any other stage: no mark.
        for stage in [0, 1, 2, 3, 4] {
            let s = advgf(&to_gstage(stage), 60_000, fr(1, FrontWeather::Petals));
            assert!(!s.dedication_marked, "no mark outside the dedication");
        }
        // PETALS during the quiet hold: no mark (the calm hold is never
        // interrupted), and the hold runs to completion.
        let holding = advg(&ggenesis(), 1_440_000);
        assert_eq!(holding.phase, Phase::Holding);
        let in_hold = advgf(&holding, 60_000, fr(1, FrontWeather::Petals));
        assert!(!in_hold.dedication_marked);
        assert_eq!(in_hold.phase, Phase::Holding);
        // Durable like the scar: renewal never clears the mark.
        let mut s = marked.clone();
        s = advg(&s, 120_000); // dedication completes
        assert_eq!(s.phase, Phase::Holding);
        s = advg(&s, 900_000); // hold ends → renewal
        assert_eq!(s.cycle, 2);
        assert!(s.dedication_marked, "the mark survives renewal");
        // A repeated PETALS id: idempotent (no observable re-marking).
        let again = advgf(&marked, 60_000, fr(1, FrontWeather::Petals));
        assert!(again.dedication_marked);
        assert_eq!(again.stage_work, 480, "work simply continues");
        // Serialization: the mark rides the checkpoint and pre-#184 blobs
        // (no key) parse false — additive, serde-default.
        let reloaded: LandmarkState = serde_json::from_str(&json(&marked)).unwrap();
        assert!(reloaded.dedication_marked);
        assert_eq!(json(&reloaded), json(&marked), "byte-stable");
        let mut v: serde_json::Value = serde_json::from_str(&json(&marked)).unwrap();
        v.as_object_mut().unwrap().remove("dedication_marked");
        let pre184: LandmarkState = serde_json::from_value(v).unwrap();
        assert!(!pre184.dedication_marked, "pre-#184 blob parses false");
    }

    #[test]
    fn garden_snow_loads_supports_bounded() {
        // SNOW loads the supports: the bounded LOAD prep step (30 s) charges
        // as elapsed before joinery resumes; never stacked, never a gate.
        assert_eq!(gprofile().prep_target_ms(), 30_000);
        assert_eq!(
            gprofile().prep_for(FrontWeather::Snow),
            Some(PrepKind::Load),
            "GARDEN snow loads the supports"
        );
        assert_eq!(serde_json::to_string(&PrepKind::Load).unwrap(), "\"LOAD\"");
        // A short SNOW window charges the prep partway (work delayed).
        let s = advgf(&ggenesis(), 10_000, fr(1, FrontWeather::Snow));
        assert_eq!(s.stage_work, 0, "prep delays all stage work");
        assert_eq!(s.prep.as_ref().unwrap().ms_done, 10_000);
        assert_eq!(s.prep.as_ref().unwrap().weather, FrontWeather::Snow);
        // A second, different SNOW id does NOT restart the step.
        let s2 = advgf(&s, 10_000, fr(2, FrontWeather::Snow));
        assert_eq!(s2.prep.as_ref().unwrap().ms_done, 20_000, "never stacked");
        // The prep completes and work resumes at full rate.
        let s3 = advgf(&s2, 10_000, fr(2, FrontWeather::Snow));
        assert!(s3.prep.is_none(), "prep complete");
        assert_eq!(s3.stage_work, 0, "window fully consumed by the prep step");
        let s4 = advg(&s3, 60_000);
        assert_eq!(s4.stage_work, 960, "full rate after the load step");
        // Routine overhead: no revision bump, no scar.
        assert_eq!((s4.revision, s4.last_scar.is_some()), (0, false));
        // SNOWSTORM: the bounded repair first, then the LOAD prep charges —
        // no endless winter hold: progress always resumes.
        let storm = advgf(&ggenesis(), 90_000, fr(1, FrontWeather::Snowstorm));
        assert_eq!(storm.phase, Phase::Working, "repair finished in-window");
        assert!(storm.last_scar.is_some(), "snowstorm left its brace");
        assert!(storm.prep.is_some(), "the load step queued behind it");
        let thawed = advg(&storm, 30_000);
        assert!(thawed.prep.is_none(), "load step complete");
        let working = advg(&thawed, 60_000);
        // worm#274: the resumed window is band-accelerated (pieces still 0),
        // so work resumes faster than the 240-unit base rate.
        assert_eq!(working.stage_work, 960, "work resumed — no winter hold");
        // A very long SNOW window stays bounded: prep (30 s) + the full
        // cycle fit inside the 39 min cap — the site renews, never strands.
        let long = advgf(&ggenesis(), u64::MAX / 2, fr(1, FrontWeather::Snow));
        // worm#274: the band shortens cycle 1, so the capped window now fits
        // prep + a full banded cycle + hold + renewal + part of cycle 2 —
        // bounded and still building, never strands.
        assert_eq!(long.phase, Phase::Working, "bounded: renewed into cycle 2");
        assert_eq!((long.cycle, long.pieces, long.revision), (2, 10, 8));
        assert!(long.prep.is_none(), "no stranded prep");
    }

    #[test]
    fn garden_storm_closes_one_exposed_span() {
        // STORM mid-crossing: the repair names PLANK_CROSSING (the exposed
        // span under construction) and the cleared storm leaves the durable
        // pale splice — the scar's bay + seam.
        let crossing = to_gstage(3);
        let s = advg(&crossing, 25_000); // 100 units in progress
        assert_eq!(s.stage_work, 100);
        let damaged = advgf(&s, 45_000, fr(1, FrontWeather::Storm));
        assert_eq!(damaged.phase, Phase::Repairing);
        assert_eq!(
            damaged.repair.as_ref().unwrap().bay,
            "PLANK_CROSSING",
            "the storm closes the exposed span"
        );
        // Save/reload at a damaged crossing: byte-stable, resumes exactly.
        let reloaded: LandmarkState = serde_json::from_str(&json(&damaged)).unwrap();
        assert_eq!(json(&reloaded), json(&damaged));
        let resumed = advg(&reloaded, 45_000);
        let uninterrupted = advg(&damaged, 45_000);
        assert_eq!(json(&resumed), json(&uninterrupted), "reload resumes exactly");
        assert_eq!(resumed.phase, Phase::Working);
        // The pale splice: deterministic scar id, named bay + seam (the
        // helper's three stage completions put the repair at revision 4).
        let scar = resumed.last_scar.as_ref().unwrap();
        assert_eq!(scar.id, "scar:1:4");
        assert_eq!(scar.weather, FrontWeather::Storm);
        assert_eq!(scar.bay, "PLANK_CROSSING");
        assert_eq!(scar.seam, "seam:1:4");
        // In-flight crossing work is never erased by the repair.
        assert_eq!(resumed.stage_work, 100, "in-progress work survives");
        // A repeated storm id: no second repair, no second scar.
        let again = advgf(&resumed, 60_000, fr(1, FrontWeather::Storm));
        assert_eq!(again.revision, resumed.revision, "repeated id: one repair");
        assert_eq!(again.last_scar.as_ref().unwrap().id, "scar:1:4");
        assert_eq!(again.phase, Phase::Working);
        // The repair names the bay under construction wherever it hits.
        let bough_hit = advgf(&ggenesis(), 1_000, fr(2, FrontWeather::Storm));
        assert_eq!(bough_hit.repair.as_ref().unwrap().bay, "SIDE_BOUGH");
        let ded_hit = advgf(&to_gstage(5), 1_000, fr(3, FrontWeather::Storm));
        assert_eq!(ded_hit.repair.as_ref().unwrap().bay, "LANTERN_SHRINE");
    }

    #[test]
    fn garden_unsupported_fronts_map_to_neutral() {
        // HURRICANE/ASHFALL/LAVARAIN are outside the garden roster
        // (ui/src/data.js weatherSupport): neutral project behavior —
        // no strip, no shield, no clean, no repair, no prep. Equal-duration
        // traces match the calm control exactly.
        for weather in [
            FrontWeather::Hurricane,
            FrontWeather::Ashfall,
            FrontWeather::Lavarain,
        ] {
            let calm = advg(&ggenesis(), 60_000);
            let front = advgf(&ggenesis(), 60_000, fr(1, weather));
            // Neutral at equal duration: identical progress (the front
            // identity is still recorded — the idempotence invariant).
            assert_eq!(front.stage_work, calm.stage_work, "{weather:?} neutral work");
            assert_eq!(front.pieces, calm.pieces);
            assert_eq!(front.revision, calm.revision);
            assert_eq!(front.phase, calm.phase);
            assert_eq!(front.applied_fronts, vec![1], "{weather:?} identity recorded");
            assert_eq!(front.phase, Phase::Working, "{weather:?} opens no repair");
            assert!(front.prep.is_none(), "{weather:?} queues no prep");
            assert!(front.last_scar.is_none(), "{weather:?} leaves no scar");
            // Repeated ids stay neutral (still no effect, full work).
            let twice = advgf(&front, 60_000, fr(1, weather));
            let calm_twice = advg(&calm, 60_000);
            assert_eq!(twice.stage_work, calm_twice.stage_work);
            // worm#274: the band can carry BOUGH to completion inside this
            // window, so the revision is no longer pinned at 0 — the invariant
            // is that a repeated neutral front tracks the calm control exactly.
            assert_eq!(twice.revision, calm_twice.revision);
        }
        // HURRICANE over the crossing: no hold either (WETFOG-only) and no
        // repair — the span simply keeps building.
        let crossing = to_gstage(3);
        let calm = advg(&crossing, 60_000);
        let hurricane = advgf(&crossing, 60_000, fr(1, FrontWeather::Hurricane));
        assert_eq!(hurricane.stage_work, calm.stage_work);
        assert_eq!(hurricane.phase, Phase::Working);
    }

    #[test]
    fn garden_front_table_covers_every_server_front() {
        // The acceptance table: all nine server FRONT_WEATHER entries,
        // each at the stage its effect keys on, against the calm control.
        // Unsupported (neutral) rows must equal calm exactly; supported
        // rows must show their bounded effect; every row resumes work once
        // the front clears (no stage ever requires a front to finish).
        // (weather, stage, expected stage_work after a 60 s window)
        // worm#274: a neutral (Rate{1,1}) front over an early stage is
        // band-accelerated exactly like the calm control, so the neutral rows
        // at BOUGH (pieces 0) carry the banded 960 — "neutral == calm" still
        // holds, both are banded. Rows at pieces >= 3, or rate-modifying
        // fronts (Rain), are band-free and keep their base-rate values.
        let table: &[(FrontWeather, usize, u64)] = &[
            (FrontWeather::Rain, 0, 480),      // growth encouraged 2× (band-free)
            (FrontWeather::Rain, 1, 120),      // joinery slowed half (band-free)
            (FrontWeather::Rain, 2, 120),
            (FrontWeather::Rain, 3, 120),
            (FrontWeather::Rain, 4, 120),
            (FrontWeather::Rain, 5, 240),      // dedication neutral (pieces >= 3)
            (FrontWeather::Hurricane, 0, 960), // neutral — banded like calm
            (FrontWeather::Ashfall, 0, 960),   // neutral (no shield) — banded
            (FrontWeather::Lavarain, 0, 960),  // neutral (no shield) — banded
            (FrontWeather::Petals, 0, 960),    // neutral outside dedication — banded
            (FrontWeather::Wetfog, 0, 960),    // neutral outside crossing — banded
            (FrontWeather::Wetfog, 5, 240),    // neutral outside crossing (pieces >= 3)
        ];
        for (weather, stage, expected) in table {
            let s = advgf(&to_gstage(*stage), 60_000, fr(1, *weather));
            assert_eq!(
                s.stage_work, *expected,
                "{weather:?} over {} expected {expected}",
                gprofile().stages[*stage].name
            );
            // The front clears: work resumes (never gated). worm#274: the
            // resumed (calm) window is band-accelerated and can carry an early
            // stage past a piece boundary — which resets stage_work but
            // advances pieces — so progress is pieces-advanced OR work-advanced.
            let resumed = advg(&s, 60_000);
            assert!(
                resumed.pieces > s.pieces || resumed.stage_work >= s.stage_work,
                "{weather:?}: work never regresses after the front"
            );
        }
        // Prep/repair/hold/mark rows (phase- or flag-level effects).
        let snow = advgf(&to_gstage(0), 10_000, fr(1, FrontWeather::Snow));
        assert_eq!(snow.stage_work, 0, "SNOW loads the supports");
        assert_eq!(snow.prep.as_ref().unwrap().ms_done, 10_000);
        let snowstorm = advgf(&to_gstage(0), 10_000, fr(1, FrontWeather::Snowstorm));
        assert_eq!(snowstorm.phase, Phase::Repairing, "SNOWSTORM is peak");
        let storm = advgf(&to_gstage(3), 10_000, fr(1, FrontWeather::Storm));
        assert_eq!(storm.phase, Phase::Repairing, "STORM is peak");
        let fog = advgf(&to_gstage(3), 60_000, fr(1, FrontWeather::Wetfog));
        assert_eq!(fog.stage_work, 0, "WETFOG holds the high crossing");
        let petals = advgf(&to_gstage(5), 60_000, fr(1, FrontWeather::Petals));
        assert!(petals.dedication_marked, "PETALS marks the dedication");
        assert_eq!(petals.stage_work, 240, "and work proceeds");
    }

    #[test]
    fn garden_wet_dry_equal_duration_traces() {
        // Equal-duration wet/dry traces: the wet trace merely redistributes
        // progress (growth faster, joinery slower) and lands exactly at the
        // cycle-1 hold start; no stage requires a front. worm#274: the sparse
        // band accelerates the *calm* baseline, so the DRY trace is no longer
        // duration-equal to WET — it completes cycle 1 early and renews.
        // DRY: a calm full cycle. Band-accelerated cycle 1 (~17 min of work)
        // + hold renews, so by 36 min the calm trace is already into cycle 2.
        let dry = advg(&advg(&ggenesis(), 1_440_000), 720_000);
        assert_eq!(
            (dry.phase, dry.cycle, dry.pieces, dry.revision),
            (Phase::Working, 2, 9, 7)
        );
        assert_eq!(dry.hold_elapsed_ms, 0, "band-accelerated: already renewed");
        // WET: RAIN over the whole 36 min (same front id every window).
        // BOUGH 6 min at 2× = 3 min; the four joinery stages double; the
        // dedication is neutral: 3 + 6 + 6 + 6 + 12 + 3 = 36 min exactly.
        let total = 2_160_000u64;
        let rain = fr(1, FrontWeather::Rain);
        let wet_big = advgf(&ggenesis(), total, rain);
        let mut wet_chunked = ggenesis();
        for _ in 0..36 {
            wet_chunked = advgf(&wet_chunked, 60_000, rain);
        }
        assert_eq!(json(&wet_big), json(&wet_chunked), "wet trace chunk-invariant");
        assert_eq!(
            (wet_big.phase, wet_big.cycle, wet_big.pieces, wet_big.revision),
            (Phase::Holding, 1, 8, 6),
            "the wet trace completes the same cycle"
        );
        assert_eq!(wet_big.hold_elapsed_ms, 0, "lands exactly at the hold start");
        // MIXED: RAIN for the first 18 min, calm after — the cycle still
        // completes without any particular weather (1_710_000 ms of work +
        // 450 s of hold inside the same 36 min).
        let mut mixed = ggenesis();
        for _ in 0..18 {
            mixed = advgf(&mixed, 60_000, rain);
        }
        assert_eq!((mixed.stage, mixed.stage_work), (3, 360), "mid-crossing at 18 min");
        for _ in 0..18 {
            mixed = advg(&mixed, 60_000);
        }
        assert_eq!(
            (mixed.phase, mixed.cycle, mixed.pieces, mixed.revision),
            (Phase::Holding, 1, 8, 6),
            "no weather required to finish"
        );
        assert_eq!(mixed.hold_elapsed_ms, 450_000);
        // The mixed trace is chunk-invariant across the rate change too.
        let mixed_two = advg(&advgf(&ggenesis(), 1_080_000, rain), 1_080_000);
        assert_eq!(json(&mixed), json(&mixed_two));
    }

    #[test]
    fn garden_renewal_renews_one_module_not_the_tree() {
        // Bounded festival renewal: one named module per cycle (side walk,
        // then festival lantern route), the completed canopy and the durable
        // scar persist — never a re-grounded site.
        let p = gprofile();
        // Damage the site first: a storm scar in cycle 1.
        let mut s = advgf(&ggenesis(), 90_000, fr(1, FrontWeather::Storm));
        let scar_id = s.last_scar.as_ref().unwrap().id.clone();
        // Three full cycles. worm#274: cycle 1 runs in the sparse band and is
        // 405_000 ms shorter than the base cycle, so consume it explicitly;
        // base-rate cycles then align one max_gap == one cycle. The storm
        // repair already bumped revision once: 1 + 3×7 = 22.
        for advance in [p.max_gap_ms() - 405_000, p.max_gap_ms(), p.max_gap_ms()] {
            s = advg(&s, advance);
        }
        assert_eq!((s.cycle, s.pieces, s.revision), (4, 24, 22));
        // The scar survived every renewal (the pale splice persists).
        assert_eq!(s.last_scar.as_ref().unwrap().id, scar_id);
        assert_eq!(s.last_scar.as_ref().unwrap().bay, "SIDE_BOUGH");
        // The renewal module is deterministic by cycle and never empty.
        for cycle in 2..=5u64 {
            let m = renewed_module(&p, cycle);
            assert!(!m.is_empty());
            assert!(p.renewal_modules.contains(&m));
        }
        assert_eq!(renewed_module(&p, 3), "FESTIVAL_LANTERN_ROUTE");
        // Serialization stays bounded across arbitrarily many renewals.
        // worm#274: consume the banded cycle 1 first so the base-rate advances
        // below land on renewal boundaries.
        let mut big = ggenesis();
        big = advg(&big, p.max_gap_ms() - 405_000);
        for _ in 0..49 {
            big = advg(&big, p.max_gap_ms());
        }
        assert_eq!((big.cycle, big.pieces, big.revision), (51, 400, 350));
        let text = json(&big);
        assert!(text.len() < 2048, "serialized state stays bounded: {}", text.len());
        let reloaded: LandmarkState = serde_json::from_str(&text).unwrap();
        assert_eq!(json(&reloaded), text, "checkpoint round-trip byte-stable");
    }

    #[test]
    fn garden_cyber_policy_delegates_unchanged() {
        // CYBER equivalence: every profile-owned consequence delegates 1:1
        // to the worm#177 table, so CYBER snapshots at identical inputs are
        // unchanged. GARDEN's Hold/Mark effects never leak into CYBER.
        let cyber = profile();
        let weathers = [
            FrontWeather::Rain,
            FrontWeather::Snow,
            FrontWeather::Snowstorm,
            FrontWeather::Storm,
            FrontWeather::Hurricane,
            FrontWeather::Petals,
            FrontWeather::Ashfall,
            FrontWeather::Wetfog,
            FrontWeather::Lavarain,
        ];
        let mut stages: Vec<&str> = cyber.stages.iter().map(|s| s.name).collect();
        stages.push("UNKNOWN_STAGE");
        for w in weathers {
            assert_eq!(cyber.peak_front(w), w.is_peak(), "{w:?} peak");
            assert_eq!(cyber.strips_panel_front(w), w.strips_panel(), "{w:?} strip");
            assert_eq!(cyber.shields_front(w), w.is_shield(), "{w:?} shield");
            assert_eq!(cyber.prep_for(w), w.prep_kind(), "{w:?} prep");
            for stage in &stages {
                let effect = cyber.stage_effect(w, stage);
                assert_eq!(
                    effect,
                    StageEffect::Rate {
                        num: 1,
                        den: w.rate_den_over(stage)
                    },
                    "CYBER {w:?} over {stage} must keep the worm#177 table"
                );
            }
        }
        // The GARDEN-only consequences never fire for CYBER.
        assert_eq!(
            cyber.stage_effect(FrontWeather::Wetfog, "BRIDGE_LIFT"),
            StageEffect::Rate { num: 1, den: 2 }
        );
        assert_eq!(
            cyber.stage_effect(FrontWeather::Rain, "GLAZING"),
            StageEffect::Rate { num: 1, den: 2 }
        );
        // ...and GARDEN's neutral rows are neutral, not CYBER's effects.
        let garden = gprofile();
        assert!(!garden.peak_front(FrontWeather::Hurricane));
        assert!(!garden.shields_front(FrontWeather::Ashfall));
        assert!(!garden.shields_front(FrontWeather::Lavarain));
        assert_eq!(garden.prep_for(FrontWeather::Ashfall), None);
        assert_eq!(garden.prep_for(FrontWeather::Lavarain), None);
    }

    #[test]
    fn garden_effects_keep_chunk_invariance() {
        // Every worm#184 effect threads the same integer carry: one large
        // vs many small advances is byte-identical (delivery stays
        // associative under rate changes, holds, marks and prep).
        let rain = fr(1, FrontWeather::Rain);
        // 2× growth over BOUGH, odd carry-active total.
        let big = advgf(&ggenesis(), 123_457, rain);
        let mut small = ggenesis();
        for _ in 0..7 {
            small = advgf(&small, 17_636, rain); // 7 × 17_636 = 123_452
        }
        small = advgf(&small, 5, rain);
        assert_eq!(json(&big), json(&small), "2× delivery chunk-invariant");
        // A rate change at the stage boundary (BOUGH 2× → CRADLE half).
        let big = advgf(&ggenesis(), 240_000, rain);
        let mut small = advgf(&ggenesis(), 100_000, rain);
        small = advgf(&small, 100_000, rain);
        small = advgf(&small, 40_000, rain);
        assert_eq!(json(&big), json(&small), "rate change chunk-invariant");
        // WETFOG hold over the crossing.
        let fog = fr(2, FrontWeather::Wetfog);
        let crossing = to_gstage(3);
        let big = advgf(&crossing, 123_457, fog);
        let mut small = crossing;
        for _ in 0..7 {
            small = advgf(&small, 17_636, fog);
        }
        small = advgf(&small, 5, fog);
        assert_eq!(json(&big), json(&small), "hold chunk-invariant");
        // PETALS mark over the dedication.
        let petals = fr(3, FrontWeather::Petals);
        let ded = to_gstage(5);
        let big = advgf(&ded, 123_457, petals);
        let mut small = ded;
        for _ in 0..7 {
            small = advgf(&small, 17_636, petals);
        }
        small = advgf(&small, 5, petals);
        assert_eq!(json(&big), json(&small), "mark chunk-invariant");
        // SNOW load prep.
        let snow = fr(4, FrontWeather::Snow);
        let big = advgf(&ggenesis(), 45_000, snow);
        let mut small = advgf(&ggenesis(), 20_000, snow);
        small = advgf(&small, 20_000, snow);
        small = advgf(&small, 5_000, snow);
        assert_eq!(json(&big), json(&small), "prep chunk-invariant");
    }

    /// worm#184 acceptance: save/reload at a damaged crossing — the state
    /// round-trips exactly (the durable scar, the additive dedication mark
    /// and every counter survive), and post-reload work continues identically
    /// to a world that never reloaded (no front re-application, no lost
    /// carry).
    #[test]
    fn garden_save_reload_at_a_damaged_crossing() {
        let mut s = to_gstage(3);
        // STORM closes the exposed span; the bounded repair completes within
        // the window and the pale splice is durable.
        s = advgf(&s, 120_000, fr(1, FrontWeather::Storm));
        assert_eq!(s.phase, Phase::Working, "the bounded repair completed");
        let scar = s.last_scar.as_ref().expect("the pale splice is durable");
        assert_eq!(scar.bay, "PLANK_CROSSING");
        assert_eq!(scar.id, "scar:1:4");

        // Save/reload: an exact round trip inside the same v2 shape.
        let raw = serde_json::to_string(&s).unwrap();
        let reloaded: LandmarkState = serde_json::from_str(&raw).expect("v2 round trip");
        assert_eq!(reloaded, s, "save/reload at a damaged crossing is exact");

        // Post-reload work continues identically: calm elapsed converges both
        // copies (scar durable, mark preserved, no front re-applied).
        let mut live = s.clone();
        let mut after = reloaded.clone();
        for _ in 0..10 {
            live = advg(&live, 60_000);
            after = advg(&after, 60_000);
        }
        assert_eq!(after, live, "the reloaded world converges with the live world");
        assert_eq!(after.last_scar.as_ref().unwrap().id, "scar:1:4");
    }

    // -- worm#187 (K2): the VOLCANO profile — four seasons -----------------

    fn vprofile() -> LandmarkProfile {
        volcano_profile()
    }

    fn vgenesis() -> LandmarkState {
        super::genesis(&vprofile(), "VOLCANO", 1337)
    }

    fn advv(s: &LandmarkState, ms: u64) -> LandmarkState {
        super::advance(s, &vprofile(), ms, None)
    }

    fn advvf(s: &LandmarkState, ms: u64, front: FrontSignal) -> LandmarkState {
        super::advance(s, &vprofile(), ms, Some(front))
    }

    fn vfront(id: u64, w: FrontWeather) -> FrontSignal {
        FrontSignal { id, weather: w }
    }

    /// Advance a calm VOLCANO genesis to the start of `stage` (stage_work 0).
    fn to_vstage(stage: usize) -> LandmarkState {
        let p = vprofile();
        let mut s = vgenesis();
        let mut guard = 0;
        while s.stage < stage {
            assert!(guard < 64, "helper: runaway advancing to stage {stage}");
            s = advv(&s, super::ms_to_next_change(&s, &p));
            guard += 1;
        }
        assert_eq!(s.stage, stage, "helper: reached stage {stage}");
        assert_eq!(s.stage_work, 0, "helper: landed on a stage boundary");
        s
    }

    /// Advance a calm VOLCANO state to the next cycle renewal (wrap).
    fn to_renewal(s: &LandmarkState) -> LandmarkState {
        let p = vprofile();
        let start_cycle = s.cycle;
        let mut cur = s.clone();
        let mut guard = 0;
        while cur.cycle == start_cycle {
            assert!(guard < 64, "helper: runaway advancing to renewal");
            cur = advv(&cur, super::ms_to_next_change(&cur, &p));
            guard += 1;
        }
        cur
    }

    /// Progress-relevant state (identity + counters) for neutral-vs-calm
    /// comparisons.
    fn vprogress(s: &LandmarkState) -> (usize, u64, u64, u64, Phase) {
        (s.stage, s.stage_work, s.pieces, s.revision, s.phase.clone())
    }

    #[test]
    fn volcano_profile_contract_and_pacing() {
        let p = vprofile();
        // The seam activates VOLCANO (worm#187, epic K leaf 2).
        assert_eq!(landmark_profile_for("VOLCANO").map(|pr| pr.name), Some("VOLCANO"));
        let s = vgenesis();
        assert_eq!(s.profile, "VOLCANO");
        assert_eq!(s.version, LANDMARK_VERSION, "additive change — version stays 2");
        assert_eq!(s.site.theme, "VOLCANO");
        assert_eq!(s.site.seed, 1337);
        assert_eq!(s.phase, Phase::Working);
        assert_eq!(s.cycle, 1);
        assert_eq!(s.pieces, 0);
        assert_eq!(s.revision, 0);
        assert!(s.last_shelf.is_none(), "no shelf before the first wrap");
        assert!(s.last_change.is_none());

        // Four seasons, one per stage, in island-year order.
        let seasons: Vec<&str> = p.stages.iter().map(|st| st.name).collect();
        assert_eq!(
            seasons,
            vec!["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST"]
        );
        for st in p.stages {
            assert_eq!(st.target_work, 1440, "2 pieces per season");
        }

        // Same measured envelope as CYBER/GARDEN (worm#274 band included).
        assert_eq!(p.piece_work, 720);
        assert_eq!(p.piece_work * WORK_DEN, 180_000, "piece = 3 min base");
        assert_eq!(p.cycle_work_ms(), 1_440_000, "cycle = 24 min");
        assert_eq!(p.hold_ms, 900_000, "hold = 15 min");
        assert_eq!(p.repair_work * WORK_DEN, 90_000, "repair = 90 s");
        assert_eq!(p.crew_activity_ms, 15_000, "crew beat = 15 s");
        assert_eq!(p.max_gap_ms(), 2_340_000, "gap = cycle + hold = 39 min");
        // The renewal fits inside one capped gap (bounded, never strands).
        assert!(p.cycle_work_ms() + p.hold_ms <= p.max_gap_ms());

        // The island's fixed sockets: vent, shore paths, overflow flank and
        // the harbor (the storm's socket — never a work stage). Everything
        // is open to weather; there is no sheltered staging bay.
        assert_eq!(
            p.bays.to_vec(),
            vec!["SUMMIT_VENT", "SHORE_PATH", "OVERFLOW_FLANK", "HARBOR"]
        );
        assert_eq!(
            p.stage_bays.to_vec(),
            vec!["SHORE_PATH", "SUMMIT_VENT", "OVERFLOW_FLANK", "OVERFLOW_FLANK"],
            "runoff washes the paths, pressure builds at the vent, the tongue \
             overflows the flank and crusts there; the harbor has no stage"
        );
        for bay in p.stage_bays {
            assert!(p.bays.contains(bay), "stage bay {bay} must exist");
        }
        assert_eq!(p.exposed_bays.to_vec(), p.bays.to_vec(), "whole island exposed");

        // The small deterministic channel set + the cycle's active tongue.
        assert_eq!(
            p.renewal_modules.to_vec(),
            vec!["TONGUE_EAST", "TONGUE_SOUTH", "TONGUE_WEST"]
        );
        assert_eq!(renewed_module(&p, 1), "TONGUE_EAST");
        assert_eq!(renewed_module(&p, 2), "TONGUE_EAST", "cycles 1–2 share EAST");
        assert_eq!(renewed_module(&p, 3), "TONGUE_SOUTH");
        assert_eq!(renewed_module(&p, 4), "TONGUE_WEST");
        assert_eq!(renewed_module(&p, 5), "TONGUE_EAST", "channels cycle");

        // Profile-owned peak policy: STORM is the only VOLCANO peak, and
        // its bounded repair names the harbor (the storm closes it).
        assert!(p.peak_front(FrontWeather::Storm));
        for w in [
            FrontWeather::Rain,
            FrontWeather::Snow,
            FrontWeather::Snowstorm,
            FrontWeather::Hurricane,
            FrontWeather::Petals,
            FrontWeather::Ashfall,
            FrontWeather::Wetfog,
            FrontWeather::Lavarain,
        ] {
            assert!(!p.peak_front(w), "{w:?} is not a VOLCANO peak");
        }
        assert_eq!(p.peak_repair_bay(FrontWeather::Storm), Some("HARBOR"));
        assert!(p.retains_shelf(), "VOLCANO retains one cooled shelf");
        assert!(!cyber_profile().retains_shelf());
        assert!(!garden_profile().retains_shelf());
        // ASHFALL loads the paths (bounded LOAD prep, any season).
        assert_eq!(p.prep_for(FrontWeather::Ashfall), Some(PrepKind::Load));
        assert_eq!(p.prep_for(FrontWeather::Snow), None, "snow is off-roster");
        // No shield, no strip for any VOLCANO front (CYBER-only mechanisms).
        for w in [
            FrontWeather::Ashfall,
            FrontWeather::Lavarain,
            FrontWeather::Hurricane,
        ] {
            assert!(!p.shields_front(w), "{w:?} must not shield VOLCANO");
            assert!(!p.strips_panel_front(w), "{w:?} must not strip VOLCANO");
        }
    }

    #[test]
    fn volcano_early_mid_done_vectors() {
        // The measured timeline, computed before implementation (all calm,
        // worm#274 band included): pieces 1–3 land at 45 s each inside the
        // sparse band; the cadence settles to base at piece 3; every season
        // boundary is a major change on a predictable work cadence; the
        // wrap cools cycle 1's channel into the first shelf.
        let p = vprofile();
        let mut s = vgenesis();

        // 45 s: first tongue piece inside the sparse band.
        s = advv(&s, 45_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (0, 720, 1, 0));
        assert!(s.last_change.is_none(), "a piece is not a major change");

        // 90 s: SPRING_RUNOFF done → SUMMER_PRESSURE (season = stage).
        s = advv(&s, 45_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 0, 2, 1));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:1:stage");
        assert_eq!(p.stages[s.stage].name, "SUMMER_PRESSURE");
        assert_eq!(p.stage_bays[s.stage], "SUMMIT_VENT");

        // 135 s: the band's third piece — the cadence settles to base here.
        s = advv(&s, 45_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 720, 3, 1));
        assert!(!early_cadence_active(&s), "band ends exactly at piece 3");

        // 315 s: SUMMER_PRESSURE done → AUTUMN_OVERFLOW.
        s = advv(&s, 180_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (2, 0, 4, 2));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:2:stage");
        assert_eq!(p.stages[s.stage].name, "AUTUMN_OVERFLOW");

        // 675 s: AUTUMN_OVERFLOW done → WINTER_CRUST.
        s = advv(&s, 360_000);
        assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (3, 0, 6, 3));
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:3:stage");
        assert_eq!(p.stages[s.stage].name, "WINTER_CRUST");
        assert_eq!(p.stage_bays[s.stage], "OVERFLOW_FLANK", "crust at the overflow");

        // 1035 s: WINTER_CRUST done → cycle complete → quiet occupied hold.
        s = advv(&s, 360_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage, s.stage_work, s.pieces, s.revision),
            (Phase::Holding, 1, 3, 1440, 8, 4)
        );
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:4:stage");

        // 1935 s: the hold ends → renewal: cycle 2, and the ending cycle's
        // channel cools into the first durable shelf.
        s = advv(&s, 900_000);
        assert_eq!(
            (s.phase, s.cycle, s.stage, s.stage_work, s.pieces, s.revision),
            (Phase::Working, 2, 0, 0, 8, 5),
            "no hard reset: pieces and revision carry on"
        );
        assert_eq!(s.last_change.as_ref().unwrap().id, "chg:2:5:renewal");
        let shelf = s.last_shelf.as_ref().expect("first shelf on first wrap");
        assert_eq!(shelf.id, "shelf:1:5");
        assert_eq!(shelf.channel, "TONGUE_EAST", "cycle 1 overflowed EAST");
        assert_eq!(shelf.cycle, 1);
        assert_eq!(shelf.revision, 5);
    }

    #[test]
    fn volcano_seasons_progress_on_elapsed_without_any_front() {
        // A quiet cycle is the norm: every season boundary is reached on
        // elapsed alone — no front is ever required (and none arrives).
        let p = vprofile();
        let mut s = vgenesis();
        for stage in 0..p.stages.len() {
            assert_eq!(s.stage, stage);
            assert!(s.applied_fronts.is_empty(), "quiet cycle: no front ids");
            assert!(s.prep.is_none() && s.repair.is_none() && s.last_scar.is_none());
            if stage + 1 < p.stages.len() {
                s = advv(&s, super::ms_to_next_change(&s, &p));
            }
        }
        // The walk landed on the final season's start; its work completes on
        // elapsed alone too.
        s = advv(&s, super::ms_to_next_change(&s, &p));
        assert_eq!(s.phase, Phase::Holding, "cycle complete on elapsed alone");
        // One single calm advance of the full cycle work also lands the
        // hold — the seasons progress without a storm in one window.
        let one_shot = advv(&vgenesis(), p.cycle_work_ms());
        assert_eq!(one_shot.phase, Phase::Holding);
        assert_eq!(one_shot.cycle, 1);
        // The hold renews quietly, cooling cycle 1's channel.
        let s = advv(&s, p.hold_ms);
        assert_eq!((s.phase, s.cycle), (Phase::Working, 2));
        let shelf = s.last_shelf.as_ref().expect("shelf on the quiet wrap");
        assert_eq!((shelf.cycle, shelf.channel.as_str()), (1, "TONGUE_EAST"));
        assert!(s.applied_fronts.is_empty());
    }

    #[test]
    fn volcano_equal_time_rain_quenches_lavarain_sustains_storm_repairs() {
        // Injected equal-time comparison at AUTUMN_OVERFLOW (the season the
        // tongue is exposed and flowing, always past the worm#274 band):
        // RAIN quenches it into crust (bounded Hold), LAVARAIN sustains the
        // channel at 2×, STORM closes the harbor (bounded repair). A brief
        // storm cannot flip the season.
        let base = to_vstage(2);
        assert_eq!(base.stage, 2);
        assert_eq!(vprofile().stages[base.stage].name, "AUTUMN_OVERFLOW");

        let calm = advv(&base, 100_000);
        assert_eq!(calm.stage_work, 400, "base rate: 100 s = 400 units");

        // RAIN: the exposed tongue is quenched — the window is consumed with
        // the work preserved (bounded Hold; resumes when it clears).
        let rain = advvf(&base, 100_000, vfront(21, FrontWeather::Rain));
        assert_eq!(rain.stage_work, 0, "quench: no work while the front runs");
        assert_eq!(rain.stage, 2, "the season does not flip");
        assert!(rain.prep.is_none() && rain.repair.is_none() && rain.last_scar.is_none());
        assert!(rain.applied_fronts.contains(&21), "front identity recorded");

        // LAVARAIN: sustains the active channel at 2× — no shield, no clean.
        let lava = advvf(&base, 100_000, vfront(22, FrontWeather::Lavarain));
        assert_eq!(lava.stage_work, 800, "2× the calm delivery");
        assert_eq!(lava.stage_work, 2 * calm.stage_work);
        assert_eq!(lava.stage, 2);
        assert!(lava.prep.is_none(), "LAVARAIN must not queue a clean (CYBER-only)");

        // Ordering: quench < calm < sustain, at equal elapsed.
        assert!(rain.stage_work < calm.stage_work);
        assert!(calm.stage_work < lava.stage_work);

        // STORM: the only peak — bounded repair naming the HARBOR (the storm
        // closes it, the repair reopens it). 90 s repair + 10 s of work.
        let storm = advvf(&base, 100_000, vfront(23, FrontWeather::Storm));
        assert_eq!(storm.phase, Phase::Working, "repair completed inside the window");
        assert_eq!(storm.stage, 2, "a brief storm cannot flip the season");
        assert_eq!(storm.stage_work, 40, "work resumes after the repair");
        let scar = storm.last_scar.as_ref().expect("storm leaves a scar");
        assert_eq!(scar.bay, "HARBOR", "the storm delays the harbor reopening");
        assert_eq!(scar.id, "scar:1:3");
        assert_eq!(scar.seam, "seam:1:3");
        assert_eq!(storm.revision, 3);

        // RAIN is neutral outside AUTUMN_OVERFLOW (quenching is the autumn
        // consequence only): at SPRING_RUNOFF it matches the calm trace.
        let spring = vgenesis();
        let calm_spring = advv(&spring, 100_000);
        let rain_spring = advvf(&spring, 100_000, vfront(24, FrontWeather::Rain));
        assert_eq!(vprogress(&rain_spring), vprogress(&calm_spring));
    }

    #[test]
    fn volcano_ashfall_loads_paths_before_work_resumes() {
        // ASHFALL loads the paths: a bounded LOAD prep step charges as
        // elapsed before stage work resumes (any season; no shield).
        let base = to_vstage(2); // AUTUMN_OVERFLOW, past the band

        // Full window: the 30 s prep charges first, work resumes with the rest.
        let full = advvf(&base, 100_000, vfront(31, FrontWeather::Ashfall));
        assert!(full.prep.is_none(), "prep step complete");
        assert_eq!(full.stage_work, 280, "100 s − 30 s prep at base rate");
        assert_eq!(full.revision, base.revision, "prep never bumps the revision");
        assert!(full.last_scar.is_none());

        // Partial window: work is frozen while the load charges.
        let partial = advvf(&base, 15_000, vfront(32, FrontWeather::Ashfall));
        let prep = partial.prep.as_ref().expect("load step pending");
        assert_eq!(prep.weather, FrontWeather::Ashfall);
        assert_eq!(prep.ms_done, 15_000);
        assert_eq!(partial.stage_work, 0, "work resumes only after the prep");

        // A second ASHFALL id never restarts the step (queued once).
        let again = advvf(&partial, 15_000, vfront(33, FrontWeather::Ashfall));
        assert!(again.prep.is_none(), "step completed, never restarted");
        assert_eq!(again.stage_work, 0, "the whole 30 s went to the load step");
        assert_eq!(again.revision, base.revision);
    }

    #[test]
    fn volcano_unsupported_fronts_are_neutral_and_emberfall_never_arrives() {
        // The client `weatherSupport` exclusion is honoured server-side:
        // SNOW/SNOWSTORM/HURRICANE/PETALS/WETFOG are neutral (no repair, no
        // strip, no prep) — they never become new presets. RAIN/LAVARAIN are
        // neutral outside AUTUMN_OVERFLOW. EMBERFALL is display-only and
        // never maps to a front signal.
        let mid = advv(&to_vstage(1), 45_000); // SUMMER_PRESSURE, past the band
        let calm = advv(&mid, 100_000);
        let calm_progress = vprogress(&calm);

        for (i, w) in [
            FrontWeather::Snow,
            FrontWeather::Snowstorm,
            FrontWeather::Hurricane,
            FrontWeather::Petals,
            FrontWeather::Wetfog,
        ]
        .into_iter()
        .enumerate()
        {
            let s = advvf(&mid, 100_000, vfront(40 + i as u64, w));
            assert_eq!(vprogress(&s), calm_progress, "{w:?} must be neutral");
            assert!(s.prep.is_none() && s.repair.is_none() && s.last_scar.is_none());
        }

        // RAIN/LAVARAIN outside the autumn overflow: neutral here too.
        for (i, w) in [FrontWeather::Rain, FrontWeather::Lavarain]
            .into_iter()
            .enumerate()
        {
            let s = advvf(&mid, 100_000, vfront(50 + i as u64, w));
            assert_eq!(vprogress(&s), calm_progress, "{w:?} neutral outside AUTUMN");
        }

        // EMBERFALL: display-only atmosphere — outside the nine-weather
        // server pool, so it never reaches the reducer.
        assert!(super::front_signal_of("EMBERFALL", 99).is_none());
        for name in ["SNOW", "SNOWSTORM", "HURRICANE", "PETALS", "WETFOG"] {
            assert!(
                super::front_signal_of(name, 1).is_some(),
                "{name} is a pool weather (neutral for VOLCANO)"
            );
        }
    }

    #[test]
    fn volcano_repeated_front_ids_apply_once_and_ring_stays_bounded() {
        // Idempotence per front id (v1 invariant): a repeated storm id never
        // re-damages; a genuinely new id does.
        let s = advvf(&vgenesis(), 100_000, vfront(7, FrontWeather::Storm));
        assert_eq!(s.revision, 1);
        assert_eq!(s.last_scar.as_ref().unwrap().id, "scar:1:1");
        assert_eq!(s.stage_work, 160, "10 s of band work after the 90 s repair");

        // Same id again: recorded, no second repair. The window still works
        // (the sparse band completes spring inside it — a legitimate stage
        // change, never a second storm).
        let s = advvf(&s, 100_000, vfront(7, FrontWeather::Storm));
        assert_eq!(s.phase, Phase::Working);
        assert_eq!(
            s.last_change.as_ref().unwrap().kind,
            super::ChangeKind::Stage,
            "the bump is the band-completed stage, not a second repair"
        );
        assert_eq!(s.last_scar.as_ref().unwrap().id, "scar:1:1", "scar unchanged");
        assert_eq!(s.stage, 1, "spring completed on elapsed, storm did not re-damage");

        // A new storm id damages again → scar replaced, rev 3 (the 90 s
        // repair completes inside the window).
        let s2 = advvf(&s, 100_000, vfront(8, FrontWeather::Storm));
        assert_eq!(s2.phase, Phase::Working);
        assert_eq!(s2.revision, 3);
        assert_eq!(s2.last_scar.as_ref().unwrap().id, "scar:1:3");

        // The applied-front ring stays bounded under churn.
        let mut s3 = vgenesis();
        for id in 100..120 {
            s3 = advvf(&s3, 1_000, vfront(id, FrontWeather::Rain));
        }
        assert_eq!(s3.applied_fronts.len(), super::FRONT_ID_RING);
    }

    #[test]
    fn volcano_chunk_invariance_with_identical_front_coverage() {
        // Large-vs-small agreement across a full cycle INCLUDING the wrap
        // and the shelf, with identical front coverage (calm, LAVARAIN and
        // STORM) — delivery stays associative and the shelf is a pure
        // function of state.
        let chunks = [60_000u64, 7, 123_451, 500_000, 1_251_542];
        let total: u64 = chunks.iter().sum();
        assert_eq!(total, 1_935_000, "a full calm cycle incl. the wrap");

        // Calm.
        let large = advv(&vgenesis(), total);
        let mut small = vgenesis();
        for c in chunks {
            small = advv(&small, c);
        }
        assert_eq!(large, small);
        assert!(large.last_shelf.is_some(), "the wrap landed in both traces");

        // LAVARAIN coverage (rate-modifying at AUTUMN only).
        let lava = vfront(22, FrontWeather::Lavarain);
        let large = advvf(&vgenesis(), total, lava);
        let mut small = vgenesis();
        for c in chunks {
            small = advvf(&small, c, lava);
        }
        assert_eq!(large, small);

        // STORM coverage (peak — repair inside a chunked window).
        let storm = vfront(23, FrontWeather::Storm);
        let large = advvf(&vgenesis(), total, storm);
        let mut small = vgenesis();
        for c in chunks {
            small = advvf(&small, c, storm);
        }
        assert_eq!(large, small);
    }

    #[test]
    fn volcano_long_absence_is_bounded_and_cold_reload_converges() {
        // An absurd gap is capped (bounded), the renewal fits inside one
        // capped gap, and a cold reload converges with the warm state.
        let p = vprofile();
        let capped = advv(&vgenesis(), u64::MAX / 2);
        assert_eq!(capped, advv(&vgenesis(), p.max_gap_ms()), "excess discarded");

        // One capped gap from genesis: the renewal lands at 1935 s, then the
        // remainder works cycle 2 (spring completes, summer starts).
        let s = advv(&vgenesis(), p.max_gap_ms());
        assert_eq!(
            (s.cycle, s.stage, s.stage_work, s.pieces, s.revision),
            (2, 1, 180, 10, 6)
        );
        assert_eq!(s.phase, Phase::Working);
        let shelf = s.last_shelf.as_ref().expect("shelf from the capped gap");
        assert_eq!((shelf.cycle, shelf.channel.as_str()), (1, "TONGUE_EAST"));
        // No hard reset: the completed core carried on (pieces 8 → 10).

        // Cold reload: the JSON round-trips exactly, and a pre-#187 block
        // (no `last_shelf` key) parses with the additive default.
        let json = serde_json::to_string(&s).expect("serialize");
        let reloaded: LandmarkState = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(reloaded, s);
        let mut pre187: serde_json::Value = serde_json::from_str(&json).expect("value");
        pre187.as_object_mut().expect("object").remove("last_shelf");
        let legacy: LandmarkState = serde_json::from_value(pre187).expect("pre-#187 block parses");
        assert!(legacy.last_shelf.is_none(), "additive serde(default)");
        assert_eq!(
            advv(&reloaded, 300_000),
            advv(&s, 300_000),
            "cold reload converges with the warm state"
        );
    }

    #[test]
    fn volcano_shelf_bounded_latest_wins_and_reconstructs_from_snapshot() {
        // Six wraps: exactly ONE previous cooled shelf retained (latest
        // wins), the channel rotation is deterministic, the state stays
        // bounded (no infinite land growth), and the wire-visible pair
        // (last_shelf.channel + renewed_module of the current cycle)
        // reconstructs the island's land story from the snapshot alone.
        let p = vprofile();
        let mut s = vgenesis();
        let expected: [&str; 6] = [
            "TONGUE_EAST",  // cycle 1 → EAST
            "TONGUE_EAST",  // cycle 2 → EAST (same-flank re-overflow)
            "TONGUE_SOUTH", // cycle 3
            "TONGUE_WEST",  // cycle 4
            "TONGUE_EAST",  // cycle 5
            "TONGUE_SOUTH", // cycle 6
        ];
        for (i, want) in expected.into_iter().enumerate() {
            let ending_cycle = s.cycle;
            s = to_renewal(&s);
            let shelf = s.last_shelf.as_ref().expect("shelf on every wrap");
            assert_eq!(shelf.cycle, ending_cycle, "wrap {i}: cooled cycle");
            assert_eq!(shelf.channel, want, "wrap {i}: channel rotation");
            assert_eq!(shelf.id, format!("shelf:{}:{}", ending_cycle, s.revision));
            // Snapshot-only reconstruction (what K3 reads off the wire):
            // previous shelf + current channel, no profile internals.
            let current = renewed_module(&p, s.cycle);
            assert_eq!(
                (shelf.channel.as_str(), current),
                (want, renewed_module(&p, ending_cycle + 1))
            );
        }
        // Bounded state: six cycles of wraps serialize to the same small
        // envelope as one (the shelf is a single record, latest wins).
        let json = serde_json::to_string(&s).expect("serialize");
        assert!(json.len() < 4_000, "state stayed bounded: {} bytes", json.len());
        assert_eq!(s.cycle, 7);
    }

    #[test]
    fn volcano_hold_is_not_interrupted_and_shelf_survives_the_wrap() {
        // The quiet occupied hold is never interrupted (a storm mid-hold
        // records its identity and does nothing else), and the wrap still
        // cools the shelf.
        let p = vprofile();
        let mut s = advv(&vgenesis(), p.cycle_work_ms());
        assert_eq!(s.phase, Phase::Holding);
        let before = s.revision;
        s = advvf(&s, 60_000, vfront(11, FrontWeather::Storm));
        assert_eq!(s.phase, Phase::Holding, "quiet hold is not interrupted");
        assert_eq!(s.revision, before, "no damage during the hold");
        assert!(s.last_scar.is_none());
        assert!(s.applied_fronts.contains(&11), "front identity still recorded");
        // The hold completes; the wrap cools cycle 1's channel.
        s = advv(&s, p.hold_ms - 60_000);
        assert_eq!((s.phase, s.cycle), (Phase::Working, 2));
        let shelf = s.last_shelf.as_ref().expect("shelf after the quiet hold");
        assert_eq!((shelf.cycle, shelf.channel.as_str()), (1, "TONGUE_EAST"));
        assert!(s.last_scar.is_none(), "the hold storm left no scar");
    }
}
