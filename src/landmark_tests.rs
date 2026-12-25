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
    assert!(
        s.last_stage_complete.is_none(),
        "worm#293: rolled-stage signal starts empty"
    );
    let p = profile();
    assert_eq!(p.cycle_work_ms(), 1_440_000);
    assert_eq!(p.max_gap_ms(), 2_340_000);
    assert_eq!(720 * WORK_DEN, 180_000);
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

#[test]
fn early_mid_done_vectors() {
    // Early band (pieces < 3 at 4x) pulls cycle 1 from 24 min to 17.25 min.
    let mut s = genesis();
    s = adv(&s, 45_000);
    assert_eq!((s.stage_work, s.pieces), (720, 1));
    s = adv(&s, 45_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 0, 2, 1));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:1:stage");
    s = adv(&s, 45_000);
    assert_eq!((s.stage_work, s.pieces), (720, 3));
    s = adv(&s, 180_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (2, 0, 4, 2));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:2:stage");
    s = adv(&s, 180_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (3, 0, 5, 3));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:3:stage");
    s = adv(&s, 360_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (4, 0, 7, 4));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:4:stage");
    s = adv(&s, 180_000);
    assert_eq!(
        (s.phase, s.cycle, s.stage_work, s.pieces, s.revision),
        (Phase::Holding, 1, 720, 8, 5)
    );
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:5:stage");
    s = adv(&s, 900_000);
    assert_eq!(
        (s.phase, s.cycle, s.stage, s.stage_work, s.hold_elapsed_ms),
        (Phase::Working, 2, 0, 0, 0)
    );
    assert_eq!((s.pieces, s.revision), (8, 6));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:2:6:renewal");
    assert_eq!(adv(&genesis(), 45_000).pieces, 1);
    assert_eq!(adv(&genesis(), 135_000).pieces, 3);
    assert_eq!(adv(&genesis(), 315_000).pieces, 4);
}

#[test]
fn one_large_vs_many_small_advances_agree() {
    let big = adv(&genesis(), 123_457);
    let mut small = genesis();
    for _ in 0..7 {
        small = adv(&small, 17_636);
    }
    small = adv(&small, 5);
    assert_eq!(
        json(&big),
        json(&small),
        "large vs chunked delivery must agree"
    );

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
    assert_eq!(small.phase, Phase::Holding);
    assert_eq!(small.cycle, 1);
}

#[test]
fn large_vs_small_with_identical_front_coverage_agree() {
    let f = peak(5);
    let big = advf(&genesis(), 600_000, f);
    let mut small = genesis();
    for _ in 0..10 {
        small = advf(&small, 60_000, f);
    }
    assert_eq!(
        json(&big),
        json(&small),
        "front coverage must not break chunk invariance"
    );
    assert_eq!(big.revision, 4);
    assert_eq!(big.last_scar.as_ref().unwrap().id, "scar:1:1");
}

#[test]
fn same_timestamp_twice_is_a_strict_noop() {
    let s1 = adv(&genesis(), 60_000);
    let s2 = adv(&s1, 0);
    let s3 = adv(&s2, 0);
    assert_eq!(json(&s1), json(&s2));
    assert_eq!(json(&s2), json(&s3));
    let recovered = adv(&s3, 60_000);
    assert_eq!(json(&recovered), json(&adv(&genesis(), 120_000)));
}

#[test]
fn backwards_time_then_recovery() {
    let s1 = adv(&genesis(), 100_000);
    let s_back = adv(&s1, 0);
    assert_eq!(json(&s1), json(&s_back));
    let s_rec = adv(&s_back, 100_000);
    assert_eq!(json(&s_rec), json(&adv(&genesis(), 200_000)));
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
    // Cap is sized for base cycle (2_340_000 ms), so banded cycle 1 spills 405 s into cycle 2.
    assert_eq!(
        (one.phase, one.cycle, one.stage, one.pieces, one.revision),
        (Phase::Working, 2, 1, 10, 7)
    );
    let mut s = genesis();
    for _ in 0..3 {
        s = adv(&s, cap.saturating_mul(1_000));
    }
    assert_eq!((s.cycle, s.pieces, s.revision), (4, 26, 19));
}

#[test]
fn night_away_from_mid_cycle_preserves_core() {
    let s = adv(&genesis(), 500_000);
    let before_pieces = s.pieces;
    let after = adv(&s, u64::MAX / 4);
    assert!(
        after.cycle <= 2,
        "cycle bounded after capped gap: {}",
        after.cycle
    );
    assert!(after.pieces >= before_pieces, "pieces never decrease");
    assert!(after.revision >= s.revision, "revision never decreases");
    assert_eq!(json(&after), json(&adv(&s, profile().max_gap_ms())));
}

#[test]
fn repeated_front_id_applies_once() {
    let f = peak(7);
    let s1 = advf(&genesis(), 30_000, f);
    assert_eq!(s1.phase, Phase::Repairing);
    assert_eq!(s1.repair.as_ref().unwrap().work, 120);
    let s2 = advf(&s1, 30_000, f);
    assert_eq!(s2.phase, Phase::Repairing);
    assert_eq!(s2.repair.as_ref().unwrap().work, 240);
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
    let s = advf(&genesis(), 10_000, f1);
    let s = adv(&s, 80_000);
    assert_eq!(s.phase, Phase::Working);
    assert_eq!(s.revision, 1);
    let s = advf(&s, 10_000, rain);
    let s = advf(&s, 10_000, f1);
    assert_eq!(
        s.phase,
        Phase::Working,
        "repeated front id must not re-trigger repair"
    );
    assert_eq!(s.revision, 1, "no duplicate revision bump");
    let s2 = advf(&s, 10_000, peak(3));
    assert_eq!(s2.phase, Phase::Repairing);
    let s2 = adv(&s2, 90_000);
    assert_eq!(s2.revision, 2);
    assert_eq!(s2.last_scar.as_ref().unwrap().id, "scar:1:2");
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
    let s = advf(&genesis(), u64::MAX / 2, peak(9));
    assert_eq!(s.revision, 7);
    assert_eq!(s.pieces, 9);
    assert_eq!(s.cycle, 2);
    assert_eq!(s.phase, Phase::Working);
    assert!(s.hold_elapsed_ms <= profile().hold_ms);
    assert_eq!(s.last_scar.as_ref().unwrap().id, "scar:1:1");
    let s2 = adv(&s, profile().hold_ms - s.hold_elapsed_ms);
    assert_eq!((s2.phase, s2.cycle), (Phase::Working, 2));
    let s3 = advf(&s2, 30_000, peak(10));
    assert_eq!(s3.phase, Phase::Repairing);
    let s3 = adv(&s3, 60_000);
    assert_eq!(s3.phase, Phase::Working);
    assert_eq!(s3.last_scar.as_ref().unwrap().id, "scar:2:11");
}

#[test]
fn repair_freezes_but_never_erases_inflight_work() {
    let s = adv(&genesis(), 25_000);
    assert_eq!(s.stage_work, 400);
    let s = advf(&s, 90_000, peak(4));
    assert_eq!(s.phase, Phase::Working);
    assert_eq!(s.stage_work, 400, "stage work frozen across repair");
    assert_eq!(s.pieces, 0);
    let s = adv(&s, 20_000);
    assert_eq!(s.stage_work, 720);
    assert_eq!(s.pieces, 1);
}

#[test]
fn hold_is_not_interrupted_and_repair_does_not_stack() {
    let mut s = adv(&genesis(), 1_440_000);
    assert_eq!(s.phase, Phase::Holding);
    let before = s.revision;
    s = advf(&s, 60_000, peak(11));
    assert_eq!(s.phase, Phase::Holding, "quiet hold is not interrupted");
    assert_eq!(s.revision, before, "no damage during the hold");
    assert!(
        s.applied_fronts.contains(&11),
        "front identity still recorded"
    );
    s = adv(&s, 840_000);
    assert_eq!((s.phase, s.cycle), (Phase::Working, 2));
    let r = advf(&genesis(), 10_000, peak(12));
    let r = advf(&r, 10_000, peak(13));
    assert_eq!(r.phase, Phase::Repairing);
    assert_eq!(r.repair.as_ref().unwrap().work, 80);
    let r = adv(&r, 80_000);
    assert_eq!(r.phase, Phase::Working);
    assert_eq!(r.revision, 1, "one repair, one bump");
}

#[test]
fn hold_completion_and_renewal_retain_the_old_scar() {
    let mut s = advf(&genesis(), 10_000, peak(21));
    s = adv(&s, 80_000);
    let scar_id = s.last_scar.as_ref().unwrap().id.clone();
    s = adv(&s, 1_430_000);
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
    assert_eq!((s.cycle, s.pieces, s.revision), (51, 402, 301));
    let blob = json(&s);
    assert!(
        blob.len() < 2048,
        "serialized state must stay O(1), got {} bytes",
        blob.len()
    );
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

#[test]
fn crew_beat_cadence_is_15s_and_independent_of_work() {
    let p = profile();
    let mut s = genesis();
    assert_eq!(crew_activity_index(&s, &p), 0);
    for beat in 1..=4 {
        s = adv(&s, 15_000);
        assert_eq!(crew_activity_index(&s, &p), beat, "one beat per 15 s");
    }
    let s = adv(&s, u64::MAX);
    assert_eq!(
        crew_activity_index(&s, &p),
        (15_000 * 4 + p.max_gap_ms()) / 15_000,
        "beat derives from processed elapsed only"
    );
}

#[test]
fn profile_seam_activates_the_activated_profiles() {
    assert_eq!(landmark_profile_for("CYBER").map(|p| p.name), Some("CYBER"));
    assert_eq!(landmark_profile_for("GARDEN").map(|p| p.name), Some("GARDEN"));
    assert_eq!(landmark_profile_for("VOLCANO").map(|p| p.name), Some("VOLCANO"));
    for theme in ["MATRIX", "ARCTIC", "DUSK", "christmas", ""] {
        assert!(landmark_profile_for(theme).is_none(), "{theme} must stay absent");
    }
}

#[test]
fn front_signal_seam_mirrors_the_world_pool() {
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
    assert!(front_signal_of("SUNSHINE", 1).is_none());
    assert!(front_signal_of("SNOWSTORM", 1).unwrap().weather.is_peak());
    assert_eq!(
        serde_json::to_string(&FrontWeather::Snowstorm).unwrap(),
        "\"SNOWSTORM\""
    );
}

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
    for i in 0..(OUTCOME_RING + 2) as u64 {
        s = record_outcome(&s, outcome(1, i, OutcomeAction::StageComplete));
    }
    assert_eq!(
        s.recent_outcomes.len(),
        OUTCOME_RING,
        "the ring is tiny and bounded — never an unbounded log"
    );
    assert_eq!(s.recent_outcomes[0].revision, 2);
    assert_eq!(
        s.recent_outcomes[OUTCOME_RING - 1].revision,
        OUTCOME_RING as u64 + 1
    );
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

fn fr(id: u64, weather: FrontWeather) -> FrontSignal {
    FrontSignal { id, weather }
}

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
    let glazing = to_stage(3);
    let clear = adv(&glazing, 60_000);
    let rain = advf(&glazing, 60_000, fr(1, FrontWeather::Rain));
    assert_eq!(clear.stage_work, 240, "calm: 60 s = 240 units");
    assert_eq!(rain.stage_work, 120, "RAIN halves the glazing rate");
    assert_eq!(
        rain.revision, clear.revision,
        "a rate modifier is not a major change"
    );
    let found_clear = adv(&genesis(), 60_000);
    let found_rain = advf(&genesis(), 60_000, fr(1, FrontWeather::Rain));
    assert_eq!(found_rain.stage_work, found_clear.stage_work);
    let after = adv(&rain, 60_000);
    assert_eq!(after.stage_work, 360, "full rate resumes after the front");
}

#[test]
fn wetfog_guides_bridge_lift_and_only_bridge_lift() {
    let lift = to_stage(2);
    let clear = adv(&lift, 60_000);
    let fog = advf(&lift, 60_000, fr(1, FrontWeather::Wetfog));
    assert_eq!(clear.stage_work, 240);
    assert_eq!(fog.stage_work, 120, "WETFOG halves the lift rate");
    assert!(FrontWeather::Wetfog.guides_lift_over("BRIDGE_LIFT"));
    assert!(!FrontWeather::Wetfog.guides_lift_over("GLAZING"));
    let found_clear = adv(&genesis(), 60_000);
    let found_fog = advf(&genesis(), 60_000, fr(1, FrontWeather::Wetfog));
    assert_eq!(found_fog.stage_work, found_clear.stage_work);
}

#[test]
fn snow_thaw_prep_is_bounded_and_never_stacks() {
    assert_eq!(profile().prep_target_ms(), 30_000, "thaw step = 30 s");
    let s = advf(&genesis(), 10_000, fr(1, FrontWeather::Snow));
    assert_eq!(s.stage_work, 0, "prep delays all stage work");
    assert_eq!(s.prep.as_ref().unwrap().ms_done, 10_000);
    let s2 = advf(&s, 10_000, fr(2, FrontWeather::Snow));
    assert_eq!(s2.prep.as_ref().unwrap().ms_done, 20_000, "prep not restarted");
    let s3 = advf(&s2, 10_000, fr(2, FrontWeather::Snow));
    assert!(s3.prep.is_none(), "prep complete");
    assert_eq!(s3.stage_work, 0, "window fully consumed by the prep step");
    let s4 = adv(&s3, 60_000);
    assert_eq!(s4.stage_work, 960, "work resumes after the thaw step");
}

#[test]
fn ashfall_and_lavarain_shield_exposed_work_then_clean() {
    for weather in [FrontWeather::Ashfall, FrontWeather::Lavarain] {
        let s = advf(&genesis(), 60_000, fr(1, weather));
        assert_eq!(s.stage_work, 0, "{weather:?} shields all work");
        assert!(s.prep.is_some(), "{weather:?} queues a clean step");
        assert_eq!(
            s.prep.as_ref().unwrap().ms_done,
            0,
            "clean not charged while shielded"
        );
        let s2 = adv(&s, 30_000);
        assert!(s2.prep.is_none(), "{weather:?} clean step complete");
        assert_eq!(s2.stage_work, 0, "clean step consumed the window");
        let s3 = adv(&s2, 60_000);
        assert_eq!(s3.stage_work, 960, "{weather:?} work resumes after clean");
    }
}

#[test]
fn hurricane_strips_one_unfinished_panel_capped() {
    let s = adv(&genesis(), 1000 * WORK_DEN / EARLY_RATE_NUM);
    assert_eq!((s.stage_work, s.pieces), (1000, 1));
    let s2 = advf(&s, 1_000, fr(1, FrontWeather::Hurricane));
    assert_eq!(
        s2.stage_work, 720,
        "in-progress 280 stripped, completed piece kept"
    );
    assert_eq!(s2.pieces, 1, "completed piece never un-completed");
    assert_eq!(s2.phase, Phase::Repairing, "hurricane is a peak front");
    let s = adv(&genesis(), 1400 * WORK_DEN / EARLY_RATE_NUM);
    let s2 = advf(&s, 1_000, fr(1, FrontWeather::Hurricane));
    assert_eq!(s2.stage_work, 1400 - PANEL_WORK, "strip capped at PANEL_WORK");
    assert_eq!(s2.pieces, 1);
    let s3 = adv(&s2, 90_000);
    assert_eq!(s3.phase, Phase::Working);
    let s4 = adv(&s3, 10_000);
    assert!(
        s4.stage_work > 1400 - PANEL_WORK,
        "stripped panel reinstalled"
    );
}

#[test]
fn storm_mid_lift_names_the_bridge_span_bay() {
    let lift = to_stage(2);
    let s = adv(&lift, 100_000);
    assert_eq!((s.stage, s.stage_work), (2, 400));
    let s2 = advf(&s, 90_000, fr(1, FrontWeather::Storm));
    assert_eq!(s2.phase, Phase::Working);
    let scar = s2.last_scar.as_ref().unwrap();
    assert_eq!(scar.bay, "BRIDGE_SPAN", "storm mid-lift isolates the span");
    assert_eq!(scar.seam, repair_seam_id(1, scar.revision), "deterministic seam");
    assert_eq!(scar.weather, FrontWeather::Storm);
    assert_eq!(s2.stage_work, 400, "lift work frozen across the repair");
}

#[test]
fn cleared_storm_brace_is_specific_and_survives_reload() {
    let s = advf(&genesis(), 90_000, fr(1, FrontWeather::Storm));
    assert_eq!(s.phase, Phase::Working);
    let scar = s.last_scar.as_ref().unwrap();
    assert_eq!(scar.bay, "CORE_WEST", "genesis stage home bay");
    assert_eq!(scar.seam, "seam:1:1");
    let blob = json(&s);
    let back: LandmarkState = serde_json::from_str(&blob).unwrap();
    assert_eq!(back.last_scar, s.last_scar, "brace survives reload");
    assert_eq!(json(&back), blob, "reload is byte-stable");
    let lift = to_stage(2);
    let s2 = advf(&lift, 90_000, fr(2, FrontWeather::Storm));
    let scar2 = s2.last_scar.as_ref().unwrap();
    assert_eq!(scar2.bay, "BRIDGE_SPAN");
    assert_ne!(scar2.bay, scar.bay, "different stage → different named bay");
}

#[test]
fn a_front_ending_between_polls_applies_once() {
    let s = advf(&genesis(), 10_000, fr(1, FrontWeather::Storm));
    assert_eq!(s.phase, Phase::Repairing, "storm damage captured once");
    assert_eq!(s.repair.as_ref().unwrap().work, 40, "10 s = 40 repair units");
    let s2 = adv(&s, 90_000);
    assert_eq!(s2.phase, Phase::Working);
    assert_eq!(s2.revision, 1, "exactly one repair bump");
    assert!(s2.last_scar.is_some());
    assert_eq!(s2.stage_work, 160, "repair-completion residual resumed work");
    let s3 = adv(&s2, 60_000);
    assert_eq!(s3.stage_work, 1120, "plain work resumes at the band rate");
}

#[test]
fn reload_during_repair_resumes_exactly() {
    let s = advf(&genesis(), 30_000, fr(1, FrontWeather::Storm));
    assert_eq!(s.phase, Phase::Repairing);
    assert_eq!(s.repair.as_ref().unwrap().work, 120);
    let blob = json(&s);
    let back: LandmarkState = serde_json::from_str(&blob).unwrap();
    assert_eq!(json(&back), blob, "mid-repair state is checkpoint-stable");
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
    let s0 = genesis();
    assert_eq!(s0.revision, 0);
    let s = advf(&s0, 30_000, fr(1, FrontWeather::Snow));
    assert!(s.prep.is_none());
    assert_eq!(s.revision, 0, "prep bumps no revision");
    assert!(s.last_scar.is_none(), "prep leaves no scar");
    assert!(s.last_change.is_none(), "prep is not a major change");
    let s2 = advf(&s0, 60_000, fr(2, FrontWeather::Ashfall));
    let s3 = adv(&s2, 30_000);
    assert_eq!(s3.revision, 0, "clean bumps no revision");
    assert!(s3.last_scar.is_none());
}

#[test]
fn petals_is_harmless_and_unknown_fronts_fail_safe() {
    let clear = adv(&genesis(), 60_000);
    let petals = advf(&genesis(), 60_000, fr(1, FrontWeather::Petals));
    assert_eq!(petals.stage_work, clear.stage_work, "PETALS does not slow work");
    assert!(petals.repair.is_none() && petals.prep.is_none() && petals.last_scar.is_none());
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
    let text = json(&s);
    let back: LandmarkState = serde_json::from_str(&text).unwrap();
    assert_eq!(json(&back), text);
    assert_eq!(
        back.recent_outcomes.len(),
        OUTCOME_RING,
        "ring capped at OUTCOME_RING"
    );

    let mut blob: serde_json::Value = serde_json::from_str(&text).unwrap();
    blob.as_object_mut().unwrap().remove("recent_outcomes");
    let old: LandmarkState = serde_json::from_value(blob).unwrap();
    assert_eq!(old.version, LANDMARK_VERSION);
    assert!(old.recent_outcomes.is_empty());
    let mut kept = old;
    kept.recent_outcomes = back.recent_outcomes.clone();
    assert_eq!(json(&kept), text);
}

#[test]
fn every_server_front_versus_clear_during_and_after() {
    let win = 60_000u64;
    let calm = adv(&genesis(), win);
    let table: &[(FrontWeather, &str)] = &[
        (FrontWeather::Rain, "off-stage"),
        (FrontWeather::Snow, "prep"),
        (FrontWeather::Snowstorm, "repair"),
        (FrontWeather::Storm, "repair"),
        (FrontWeather::Hurricane, "repair"),
        (FrontWeather::Petals, "harmless"),
        (FrontWeather::Ashfall, "shield"),
        (FrontWeather::Wetfog, "off-stage"),
        (FrontWeather::Lavarain, "shield"),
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
        let after = adv(&s, win);
        assert!(
            after.pieces > s.pieces || after.stage_work >= s.stage_work,
            "{weather:?} work never regresses after the front"
        );
    }
}

#[test]
fn rate_modifier_keeps_chunk_invariance() {
    let glazing = to_stage(3);
    let rain = fr(1, FrontWeather::Rain);
    let big = advf(&glazing, 123_457, rain);
    let mut small = glazing;
    for _ in 0..7 {
        small = advf(&small, 17_636, rain);
    }
    small = advf(&small, 5, rain);
    assert_eq!(
        json(&big),
        json(&small),
        "rate-modified delivery must stay chunk-invariant"
    );
}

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
    let p = gprofile();
    assert_eq!(p.name, "GARDEN");
    let names: Vec<&str> = p.stages.iter().map(|s| s.name).collect();
    assert_eq!(
        names,
        vec!["BOUGH", "CRADLE", "STAIR", "CROSSING", "ROOF", "DEDICATION"]
    );
    assert_eq!(p.cycle_work_ms(), 1_440_000, "cycle = 24 min");
    assert_eq!(p.max_gap_ms(), 2_340_000, "cap = 39 min");
    assert_eq!(720 * WORK_DEN, 180_000, "one piece = 3 min");
    assert_eq!(p.hold_ms, 900_000, "hold = 15 min");
    assert_eq!(p.repair_work, 360, "repair = 90 s");
    assert_eq!(p.crew_activity_ms, 15_000);
    assert_eq!(p.prep_target_ms(), 30_000);
    assert_eq!(p.bays.len(), 6);
    assert_eq!(p.stage_bays.len(), p.stages.len());
    for bay in p.stage_bays.iter().chain(p.exposed_bays.iter()) {
        assert!(p.bays.contains(bay), "{bay} must be a named socket");
    }
    assert!(!p.is_exposed_bay("CRADLE_FORK"));
    assert!(!p.is_exposed_bay("LANTERN_SHRINE"));
    for exposed in ["SIDE_BOUGH", "LASHED_STAIR", "PLANK_CROSSING", "COPPER_ROOF"] {
        assert!(p.is_exposed_bay(exposed), "{exposed} is open to weather");
    }
    assert_eq!(p.renewal_modules, &["SIDE_WALK", "FESTIVAL_LANTERN_ROUTE"]);
    assert_eq!(renewed_module(&p, 1), "SIDE_WALK");
    assert_eq!(renewed_module(&p, 2), "SIDE_WALK");
    assert_eq!(renewed_module(&p, 3), "FESTIVAL_LANTERN_ROUTE");
    assert_eq!(renewed_module(&p, 4), "SIDE_WALK");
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
    let mut s = ggenesis();
    s = advg(&s, 45_000);
    assert_eq!((s.stage_work, s.pieces), (720, 1));
    s = advg(&s, 45_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 0, 2, 1));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:1:stage");
    s = advg(&s, 45_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (2, 0, 3, 2));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:2:stage");
    s = advg(&s, 180_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (3, 0, 4, 3));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:3:stage");
    s = advg(&s, 180_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (4, 0, 5, 4));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:4:stage");
    s = advg(&s, 360_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (5, 0, 7, 5));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:5:stage");
    s = advg(&s, 180_000);
    assert_eq!(
        (s.phase, s.cycle, s.stage_work, s.pieces, s.revision),
        (Phase::Holding, 1, 720, 8, 6)
    );
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:6:stage");
    s = advg(&s, 900_000);
    assert_eq!(
        (s.phase, s.cycle, s.stage, s.stage_work, s.hold_elapsed_ms),
        (Phase::Working, 2, 0, 0, 0)
    );
    assert_eq!((s.pieces, s.revision), (8, 7));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:2:7:renewal");
    assert_eq!(advg(&ggenesis(), 45_000).pieces, 1);
    assert_eq!(advg(&ggenesis(), 135_000).pieces, 3);
    assert_eq!(advg(&ggenesis(), 315_000).pieces, 4);
}

#[test]
fn garden_structure_never_precedes_its_branch() {
    let p = gprofile();
    assert_eq!(p.stages[0].name, "BOUGH");
    assert_eq!(p.stages.last().unwrap().name, "DEDICATION");
    let at_stage_start = |stage: usize| -> u64 {
        to_gstage(stage).pieces
    };
    assert_eq!(at_stage_start(0), 0);
    assert_eq!(at_stage_start(1), 2, "bough installed before the cradle");
    assert_eq!(at_stage_start(2), 3, "cradle before the stair");
    assert_eq!(at_stage_start(3), 4, "stair before the crossing");
    assert_eq!(at_stage_start(4), 5, "crossing (support) before the roof");
    assert_eq!(at_stage_start(5), 7, "roof before the dedication");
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
    let calm_bough = advg(&ggenesis(), 60_000);
    let rain_bough = advgf(&ggenesis(), 60_000, fr(1, FrontWeather::Rain));
    assert_eq!(calm_bough.stage_work, 960, "calm BOUGH is band-accelerated");
    assert_eq!(rain_bough.stage_work, 480, "RAIN doubles bough growth (2× base 240)");
    assert_eq!(
        rain_bough.revision, calm_bough.revision,
        "a rate modifier is not a major change"
    );
    for stage in [2, 3, 4] {
        let name = gprofile().stages[stage].name;
        let calm = advg(&to_gstage(stage), 60_000);
        let rain = advgf(&to_gstage(stage), 60_000, fr(1, FrontWeather::Rain));
        assert_eq!(calm.stage_work, 240, "{name} calm");
        assert_eq!(rain.stage_work, 120, "RAIN slows {name} joinery");
    }
    let calm_ded = advg(&to_gstage(5), 60_000);
    let rain_ded = advgf(&to_gstage(5), 60_000, fr(1, FrontWeather::Rain));
    assert_eq!(rain_ded.stage_work, calm_ded.stage_work);
    let after = advg(&rain_bough, 60_000);
    assert!(after.pieces > rain_bough.pieces, "work resumes after RAIN");
}

#[test]
fn garden_wetfog_holds_the_high_crossing() {
    let crossing = to_gstage(3);
    let held = advgf(&crossing, 60_000, fr(1, FrontWeather::Wetfog));
    assert_eq!(held.stage_work, 0, "the crossing is held");
    assert_eq!(held.phase, Phase::Working, "a hold is not damage");
    assert!(held.prep.is_none(), "no prep charge during the hold");
    assert!(held.repair.is_none());
    assert_eq!(held.revision, crossing.revision, "a hold is not a major change");
    let resumed = advg(&held, 60_000);
    assert_eq!(resumed.stage_work, 240, "work resumes after WETFOG");
    let long_hold = advgf(&crossing, 300_000, fr(1, FrontWeather::Wetfog));
    assert_eq!(long_hold.stage_work, 0);
    let after = advg(&long_hold, 60_000);
    assert_eq!(after.stage_work, 240, "bounded hold, then work");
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
    let ded = to_gstage(5);
    let calm = advg(&ded, 60_000);
    let marked = advgf(&ded, 60_000, fr(1, FrontWeather::Petals));
    assert!(marked.dedication_marked, "PETALS marks a ready dedication");
    assert_eq!(marked.stage_work, calm.stage_work, "work proceeds");
    assert_eq!(marked.revision, ded.revision, "the mark is not a major change");
    assert!(marked.last_scar.is_none());
    for stage in [0, 1, 2, 3, 4] {
        let s = advgf(&to_gstage(stage), 60_000, fr(1, FrontWeather::Petals));
        assert!(!s.dedication_marked, "no mark outside the dedication");
    }
    let holding = advg(&ggenesis(), 1_440_000);
    assert_eq!(holding.phase, Phase::Holding);
    let in_hold = advgf(&holding, 60_000, fr(1, FrontWeather::Petals));
    assert!(!in_hold.dedication_marked);
    assert_eq!(in_hold.phase, Phase::Holding);
    let mut s = marked.clone();
    s = advg(&s, 120_000);
    assert_eq!(s.phase, Phase::Holding);
    s = advg(&s, 900_000);
    assert_eq!(s.cycle, 2);
    assert!(s.dedication_marked, "the mark survives renewal");
    let again = advgf(&marked, 60_000, fr(1, FrontWeather::Petals));
    assert!(again.dedication_marked);
    assert_eq!(again.stage_work, 480, "work simply continues");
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
    assert_eq!(gprofile().prep_target_ms(), 30_000);
    assert_eq!(
        gprofile().prep_for(FrontWeather::Snow),
        Some(PrepKind::Load),
        "GARDEN snow loads the supports"
    );
    assert_eq!(serde_json::to_string(&PrepKind::Load).unwrap(), "\"LOAD\"");
    let s = advgf(&ggenesis(), 10_000, fr(1, FrontWeather::Snow));
    assert_eq!(s.stage_work, 0, "prep delays all stage work");
    assert_eq!(s.prep.as_ref().unwrap().ms_done, 10_000);
    assert_eq!(s.prep.as_ref().unwrap().weather, FrontWeather::Snow);
    let s2 = advgf(&s, 10_000, fr(2, FrontWeather::Snow));
    assert_eq!(s2.prep.as_ref().unwrap().ms_done, 20_000, "never stacked");
    let s3 = advgf(&s2, 10_000, fr(2, FrontWeather::Snow));
    assert!(s3.prep.is_none(), "prep complete");
    assert_eq!(s3.stage_work, 0, "window fully consumed by the prep step");
    let s4 = advg(&s3, 60_000);
    assert_eq!(s4.stage_work, 960, "full rate after the load step");
    assert_eq!((s4.revision, s4.last_scar.is_some()), (0, false));
    let storm = advgf(&ggenesis(), 90_000, fr(1, FrontWeather::Snowstorm));
    assert_eq!(storm.phase, Phase::Working, "repair finished in-window");
    assert!(storm.last_scar.is_some(), "snowstorm left its brace");
    assert!(storm.prep.is_some(), "the load step queued behind it");
    let thawed = advg(&storm, 30_000);
    assert!(thawed.prep.is_none(), "load step complete");
    let working = advg(&thawed, 60_000);
    assert_eq!(working.stage_work, 960, "work resumed — no winter hold");
    let long = advgf(&ggenesis(), u64::MAX / 2, fr(1, FrontWeather::Snow));
    assert_eq!(long.phase, Phase::Working, "bounded: renewed into cycle 2");
    assert_eq!((long.cycle, long.pieces, long.revision), (2, 10, 8));
    assert!(long.prep.is_none(), "no stranded prep");
}

#[test]
fn garden_storm_closes_one_exposed_span() {
    let crossing = to_gstage(3);
    let s = advg(&crossing, 25_000);
    assert_eq!(s.stage_work, 100);
    let damaged = advgf(&s, 45_000, fr(1, FrontWeather::Storm));
    assert_eq!(damaged.phase, Phase::Repairing);
    assert_eq!(
        damaged.repair.as_ref().unwrap().bay,
        "PLANK_CROSSING",
        "the storm closes the exposed span"
    );
    let reloaded: LandmarkState = serde_json::from_str(&json(&damaged)).unwrap();
    assert_eq!(json(&reloaded), json(&damaged));
    let resumed = advg(&reloaded, 45_000);
    let uninterrupted = advg(&damaged, 45_000);
    assert_eq!(json(&resumed), json(&uninterrupted), "reload resumes exactly");
    assert_eq!(resumed.phase, Phase::Working);
    let scar = resumed.last_scar.as_ref().unwrap();
    assert_eq!(scar.id, "scar:1:4");
    assert_eq!(scar.weather, FrontWeather::Storm);
    assert_eq!(scar.bay, "PLANK_CROSSING");
    assert_eq!(scar.seam, "seam:1:4");
    assert_eq!(resumed.stage_work, 100, "in-progress work survives");
    let again = advgf(&resumed, 60_000, fr(1, FrontWeather::Storm));
    assert_eq!(again.revision, resumed.revision, "repeated id: one repair");
    assert_eq!(again.last_scar.as_ref().unwrap().id, "scar:1:4");
    assert_eq!(again.phase, Phase::Working);
    let bough_hit = advgf(&ggenesis(), 1_000, fr(2, FrontWeather::Storm));
    assert_eq!(bough_hit.repair.as_ref().unwrap().bay, "SIDE_BOUGH");
    let ded_hit = advgf(&to_gstage(5), 1_000, fr(3, FrontWeather::Storm));
    assert_eq!(ded_hit.repair.as_ref().unwrap().bay, "LANTERN_SHRINE");
}

#[test]
fn garden_unsupported_fronts_map_to_neutral() {
    for weather in [
        FrontWeather::Hurricane,
        FrontWeather::Ashfall,
        FrontWeather::Lavarain,
    ] {
        let calm = advg(&ggenesis(), 60_000);
        let front = advgf(&ggenesis(), 60_000, fr(1, weather));
        assert_eq!(front.stage_work, calm.stage_work, "{weather:?} neutral work");
        assert_eq!(front.pieces, calm.pieces);
        assert_eq!(front.revision, calm.revision);
        assert_eq!(front.phase, calm.phase);
        assert_eq!(front.applied_fronts, vec![1], "{weather:?} identity recorded");
        assert_eq!(front.phase, Phase::Working, "{weather:?} opens no repair");
        assert!(front.prep.is_none(), "{weather:?} queues no prep");
        assert!(front.last_scar.is_none(), "{weather:?} leaves no scar");
        let twice = advgf(&front, 60_000, fr(1, weather));
        let calm_twice = advg(&calm, 60_000);
        assert_eq!(twice.stage_work, calm_twice.stage_work);
        assert_eq!(twice.revision, calm_twice.revision);
    }
    let crossing = to_gstage(3);
    let calm = advg(&crossing, 60_000);
    let hurricane = advgf(&crossing, 60_000, fr(1, FrontWeather::Hurricane));
    assert_eq!(hurricane.stage_work, calm.stage_work);
    assert_eq!(hurricane.phase, Phase::Working);
}

#[test]
fn garden_front_table_covers_every_server_front() {
    let table: &[(FrontWeather, usize, u64)] = &[
        (FrontWeather::Rain, 0, 480),
        (FrontWeather::Rain, 1, 120),
        (FrontWeather::Rain, 2, 120),
        (FrontWeather::Rain, 3, 120),
        (FrontWeather::Rain, 4, 120),
        (FrontWeather::Rain, 5, 240),
        (FrontWeather::Hurricane, 0, 960),
        (FrontWeather::Ashfall, 0, 960),
        (FrontWeather::Lavarain, 0, 960),
        (FrontWeather::Petals, 0, 960),
        (FrontWeather::Wetfog, 0, 960),
        (FrontWeather::Wetfog, 5, 240),
    ];
    for (weather, stage, expected) in table {
        let s = advgf(&to_gstage(*stage), 60_000, fr(1, *weather));
        assert_eq!(
            s.stage_work, *expected,
            "{weather:?} over {} expected {expected}",
            gprofile().stages[*stage].name
        );
        let resumed = advg(&s, 60_000);
        assert!(
            resumed.pieces > s.pieces || resumed.stage_work >= s.stage_work,
            "{weather:?}: work never regresses after the front"
        );
    }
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
    let dry = advg(&advg(&ggenesis(), 1_440_000), 720_000);
    assert_eq!(
        (dry.phase, dry.cycle, dry.pieces, dry.revision),
        (Phase::Working, 2, 9, 7)
    );
    assert_eq!(dry.hold_elapsed_ms, 0, "band-accelerated: already renewed");
    // RAIN over 36 min: BOUGH 3m (2x) + 4 joinery stages (6+6+6+12m at 0.5x) + DEDICATION 3m = 36m.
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
    let mixed_two = advg(&advgf(&ggenesis(), 1_080_000, rain), 1_080_000);
    assert_eq!(json(&mixed), json(&mixed_two));
}

#[test]
fn garden_renewal_renews_one_module_not_the_tree() {
    let p = gprofile();
    let mut s = advgf(&ggenesis(), 90_000, fr(1, FrontWeather::Storm));
    let scar_id = s.last_scar.as_ref().unwrap().id.clone();
    for advance in [p.max_gap_ms() - 405_000, p.max_gap_ms(), p.max_gap_ms()] {
        s = advg(&s, advance);
    }
    assert_eq!((s.cycle, s.pieces, s.revision), (4, 24, 22));
    assert_eq!(s.last_scar.as_ref().unwrap().id, scar_id);
    assert_eq!(s.last_scar.as_ref().unwrap().bay, "SIDE_BOUGH");
    for cycle in 2..=5u64 {
        let m = renewed_module(&p, cycle);
        assert!(!m.is_empty());
        assert!(p.renewal_modules.contains(&m));
    }
    assert_eq!(renewed_module(&p, 3), "FESTIVAL_LANTERN_ROUTE");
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
    assert_eq!(
        cyber.stage_effect(FrontWeather::Wetfog, "BRIDGE_LIFT"),
        StageEffect::Rate { num: 1, den: 2 }
    );
    assert_eq!(
        cyber.stage_effect(FrontWeather::Rain, "GLAZING"),
        StageEffect::Rate { num: 1, den: 2 }
    );
    let garden = gprofile();
    assert!(!garden.peak_front(FrontWeather::Hurricane));
    assert!(!garden.shields_front(FrontWeather::Ashfall));
    assert!(!garden.shields_front(FrontWeather::Lavarain));
    assert_eq!(garden.prep_for(FrontWeather::Ashfall), None);
    assert_eq!(garden.prep_for(FrontWeather::Lavarain), None);
}

#[test]
fn garden_effects_keep_chunk_invariance() {
    let rain = fr(1, FrontWeather::Rain);
    let big = advgf(&ggenesis(), 123_457, rain);
    let mut small = ggenesis();
    for _ in 0..7 {
        small = advgf(&small, 17_636, rain);
    }
    small = advgf(&small, 5, rain);
    assert_eq!(json(&big), json(&small), "2× delivery chunk-invariant");
    let big = advgf(&ggenesis(), 240_000, rain);
    let mut small = advgf(&ggenesis(), 100_000, rain);
    small = advgf(&small, 100_000, rain);
    small = advgf(&small, 40_000, rain);
    assert_eq!(json(&big), json(&small), "rate change chunk-invariant");
    let fog = fr(2, FrontWeather::Wetfog);
    let crossing = to_gstage(3);
    let big = advgf(&crossing, 123_457, fog);
    let mut small = crossing;
    for _ in 0..7 {
        small = advgf(&small, 17_636, fog);
    }
    small = advgf(&small, 5, fog);
    assert_eq!(json(&big), json(&small), "hold chunk-invariant");
    let petals = fr(3, FrontWeather::Petals);
    let ded = to_gstage(5);
    let big = advgf(&ded, 123_457, petals);
    let mut small = ded;
    for _ in 0..7 {
        small = advgf(&small, 17_636, petals);
    }
    small = advgf(&small, 5, petals);
    assert_eq!(json(&big), json(&small), "mark chunk-invariant");
    let snow = fr(4, FrontWeather::Snow);
    let big = advgf(&ggenesis(), 45_000, snow);
    let mut small = advgf(&ggenesis(), 20_000, snow);
    small = advgf(&small, 20_000, snow);
    small = advgf(&small, 5_000, snow);
    assert_eq!(json(&big), json(&small), "prep chunk-invariant");
}

#[test]
fn garden_save_reload_at_a_damaged_crossing() {
    let mut s = to_gstage(3);
    s = advgf(&s, 120_000, fr(1, FrontWeather::Storm));
    assert_eq!(s.phase, Phase::Working, "the bounded repair completed");
    let scar = s.last_scar.as_ref().expect("the pale splice is durable");
    assert_eq!(scar.bay, "PLANK_CROSSING");
    assert_eq!(scar.id, "scar:1:4");

    let raw = serde_json::to_string(&s).unwrap();
    let reloaded: LandmarkState = serde_json::from_str(&raw).expect("v2 round trip");
    assert_eq!(reloaded, s, "save/reload at a damaged crossing is exact");

    let mut live = s.clone();
    let mut after = reloaded.clone();
    for _ in 0..10 {
        live = advg(&live, 60_000);
        after = advg(&after, 60_000);
    }
    assert_eq!(after, live, "the reloaded world converges with the live world");
    assert_eq!(after.last_scar.as_ref().unwrap().id, "scar:1:4");
}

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

fn vprogress(s: &LandmarkState) -> (usize, u64, u64, u64, Phase) {
    (s.stage, s.stage_work, s.pieces, s.revision, s.phase.clone())
}

#[test]
fn volcano_profile_contract_and_pacing() {
    let p = vprofile();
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

    let seasons: Vec<&str> = p.stages.iter().map(|st| st.name).collect();
    assert_eq!(
        seasons,
        vec!["SPRING_RUNOFF", "SUMMER_PRESSURE", "AUTUMN_OVERFLOW", "WINTER_CRUST"]
    );
    for st in p.stages {
        assert_eq!(st.target_work, 1440, "2 pieces per season");
    }

    assert_eq!(p.piece_work, 720);
    assert_eq!(p.piece_work * WORK_DEN, 180_000, "piece = 3 min base");
    assert_eq!(p.cycle_work_ms(), 1_440_000, "cycle = 24 min");
    assert_eq!(p.hold_ms, 900_000, "hold = 15 min");
    assert_eq!(p.repair_work * WORK_DEN, 90_000, "repair = 90 s");
    assert_eq!(p.crew_activity_ms, 15_000, "crew beat = 15 s");
    assert_eq!(p.max_gap_ms(), 2_340_000, "gap = cycle + hold = 39 min");
    assert!(p.cycle_work_ms() + p.hold_ms <= p.max_gap_ms());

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

    assert_eq!(
        p.renewal_modules.to_vec(),
        vec!["TONGUE_EAST", "TONGUE_SOUTH", "TONGUE_WEST"]
    );
    assert_eq!(renewed_module(&p, 1), "TONGUE_EAST");
    assert_eq!(renewed_module(&p, 2), "TONGUE_EAST", "cycles 1–2 share EAST");
    assert_eq!(renewed_module(&p, 3), "TONGUE_SOUTH");
    assert_eq!(renewed_module(&p, 4), "TONGUE_WEST");
    assert_eq!(renewed_module(&p, 5), "TONGUE_EAST", "channels cycle");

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
    assert_eq!(p.prep_for(FrontWeather::Ashfall), Some(PrepKind::Load));
    assert_eq!(p.prep_for(FrontWeather::Snow), None, "snow is off-roster");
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
    let p = vprofile();
    let mut s = vgenesis();

    s = advv(&s, 45_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (0, 720, 1, 0));
    assert!(s.last_change.is_none(), "a piece is not a major change");

    s = advv(&s, 45_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 0, 2, 1));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:1:stage");
    assert_eq!(p.stages[s.stage].name, "SUMMER_PRESSURE");
    assert_eq!(p.stage_bays[s.stage], "SUMMIT_VENT");

    s = advv(&s, 45_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (1, 720, 3, 1));
    assert!(!early_cadence_active(&s), "band ends exactly at piece 3");

    s = advv(&s, 180_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (2, 0, 4, 2));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:2:stage");
    assert_eq!(p.stages[s.stage].name, "AUTUMN_OVERFLOW");

    s = advv(&s, 360_000);
    assert_eq!((s.stage, s.stage_work, s.pieces, s.revision), (3, 0, 6, 3));
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:3:stage");
    assert_eq!(p.stages[s.stage].name, "WINTER_CRUST");
    assert_eq!(p.stage_bays[s.stage], "OVERFLOW_FLANK", "crust at the overflow");

    s = advv(&s, 360_000);
    assert_eq!(
        (s.phase, s.cycle, s.stage, s.stage_work, s.pieces, s.revision),
        (Phase::Holding, 1, 3, 1440, 8, 4)
    );
    assert_eq!(s.last_change.as_ref().unwrap().id, "chg:1:4:stage");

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
fn volcano_rolled_stage_completion_is_observable_via_signal() {
    let p = vprofile();
    let mut s = vgenesis();
    assert!(s.last_stage_complete.is_none(), "nothing completed at genesis");

    s = advv(&s, 90_000);
    assert_eq!(s.stage, 1);
    assert_eq!(
        s.last_stage_complete,
        Some(StageComplete {
            stage: "SPRING_RUNOFF".to_string(),
            cycle: 1
        })
    );

    s = advv(&s, 225_000);
    assert_eq!(s.stage, 2);
    assert_eq!(
        s.last_stage_complete,
        Some(StageComplete {
            stage: "SUMMER_PRESSURE".to_string(),
            cycle: 1
        })
    );

    s = advv(&s, 360_000);
    assert_eq!((s.stage, s.stage_work), (3, 0), "rolled to WINTER_CRUST @ 0");
    assert_eq!(
        s.last_stage_complete,
        Some(StageComplete {
            stage: "AUTUMN_OVERFLOW".to_string(),
            cycle: 1
        }),
        "the K3 contact beat's fire input is observable after the roll"
    );

    // Final stage parks in Holding and does not overwrite last_stage_complete.
    s = advv(&s, 360_000);
    assert_eq!(s.phase, Phase::Holding);
    assert_eq!(s.stage_work, p.stages[3].target_work);
    assert_eq!(
        s.last_stage_complete,
        Some(StageComplete {
            stage: "AUTUMN_OVERFLOW".to_string(),
            cycle: 1
        }),
        "final-stage completion never overwrites the rolled-stage signal"
    );

    s = advv(&s, p.hold_ms);
    assert_eq!((s.phase, s.cycle, s.stage), (Phase::Working, 2, 0));
    assert_eq!(
        s.last_stage_complete,
        Some(StageComplete {
            stage: "AUTUMN_OVERFLOW".to_string(),
            cycle: 1
        }),
        "stale-cycle stamp: never re-fires in the new cycle"
    );
}

#[test]
fn non_final_rolls_record_the_signal_on_every_theme() {
    let p = profile();
    let mut s = genesis();
    s = adv(&s, super::ms_to_next_change(&s, &p));
    assert_eq!(s.stage, 1);
    assert_eq!(
        s.last_stage_complete,
        Some(StageComplete {
            stage: "FOUNDATION".to_string(),
            cycle: 1
        })
    );
    let g = gprofile();
    let mut gs = ggenesis();
    gs = advg(&gs, super::ms_to_next_change(&gs, &g));
    assert_eq!(gs.stage, 1);
    assert_eq!(
        gs.last_stage_complete,
        Some(StageComplete {
            stage: "BOUGH".to_string(),
            cycle: 1
        })
    );
    let v = vprofile();
    let mut vs = vgenesis();
    vs = advv(&vs, super::ms_to_next_change(&vs, &v));
    assert_eq!(vs.stage, 1);
    assert_eq!(
        vs.last_stage_complete,
        Some(StageComplete {
            stage: "SPRING_RUNOFF".to_string(),
            cycle: 1
        })
    );
}

#[test]
fn stage_complete_signal_roundtrips_and_pre_293_blobs_parse_empty() {
    let mut s = genesis();
    s = adv(&s, 90_000);
    assert!(s.last_stage_complete.is_some());
    let text = json(&s);
    let back: LandmarkState = serde_json::from_str(&text).unwrap();
    assert_eq!(json(&back), text);
    assert_eq!(back, s);

    let mut blob: serde_json::Value = serde_json::from_str(&text).unwrap();
    blob.as_object_mut().unwrap().remove("last_stage_complete");
    let old: LandmarkState = serde_json::from_value(blob).unwrap();
    assert_eq!(old.version, LANDMARK_VERSION);
    assert!(old.last_stage_complete.is_none());
    let mut kept = old;
    kept.last_stage_complete = back.last_stage_complete.clone();
    assert_eq!(json(&kept), text);
}

#[test]
fn volcano_seasons_progress_on_elapsed_without_any_front() {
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
    s = advv(&s, super::ms_to_next_change(&s, &p));
    assert_eq!(s.phase, Phase::Holding, "cycle complete on elapsed alone");
    let one_shot = advv(&vgenesis(), p.cycle_work_ms());
    assert_eq!(one_shot.phase, Phase::Holding);
    assert_eq!(one_shot.cycle, 1);
    let s = advv(&s, p.hold_ms);
    assert_eq!((s.phase, s.cycle), (Phase::Working, 2));
    let shelf = s.last_shelf.as_ref().expect("shelf on the quiet wrap");
    assert_eq!((shelf.cycle, shelf.channel.as_str()), (1, "TONGUE_EAST"));
    assert!(s.applied_fronts.is_empty());
}

#[test]
fn volcano_equal_time_rain_quenches_lavarain_sustains_storm_repairs() {
    let base = to_vstage(2);
    assert_eq!(base.stage, 2);
    assert_eq!(vprofile().stages[base.stage].name, "AUTUMN_OVERFLOW");

    let calm = advv(&base, 100_000);
    assert_eq!(calm.stage_work, 400, "base rate: 100 s = 400 units");

    let rain = advvf(&base, 100_000, vfront(21, FrontWeather::Rain));
    assert_eq!(rain.stage_work, 0, "quench: no work while the front runs");
    assert_eq!(rain.stage, 2, "the season does not flip");
    assert!(rain.prep.is_none() && rain.repair.is_none() && rain.last_scar.is_none());
    assert!(rain.applied_fronts.contains(&21), "front identity recorded");

    let lava = advvf(&base, 100_000, vfront(22, FrontWeather::Lavarain));
    assert_eq!(lava.stage_work, 800, "2× the calm delivery");
    assert_eq!(lava.stage_work, 2 * calm.stage_work);
    assert_eq!(lava.stage, 2);
    assert!(lava.prep.is_none(), "LAVARAIN must not queue a clean (CYBER-only)");

    assert!(rain.stage_work < calm.stage_work);
    assert!(calm.stage_work < lava.stage_work);

    let storm = advvf(&base, 100_000, vfront(23, FrontWeather::Storm));
    assert_eq!(storm.phase, Phase::Working, "repair completed inside the window");
    assert_eq!(storm.stage, 2, "a brief storm cannot flip the season");
    assert_eq!(storm.stage_work, 40, "work resumes after the repair");
    let scar = storm.last_scar.as_ref().expect("storm leaves a scar");
    assert_eq!(scar.bay, "HARBOR", "the storm delays the harbor reopening");
    assert_eq!(scar.id, "scar:1:3");
    assert_eq!(scar.seam, "seam:1:3");
    assert_eq!(storm.revision, 3);

    let spring = vgenesis();
    let calm_spring = advv(&spring, 100_000);
    let rain_spring = advvf(&spring, 100_000, vfront(24, FrontWeather::Rain));
    assert_eq!(vprogress(&rain_spring), vprogress(&calm_spring));
}

#[test]
fn volcano_ashfall_loads_paths_before_work_resumes() {
    let base = to_vstage(2);

    let full = advvf(&base, 100_000, vfront(31, FrontWeather::Ashfall));
    assert!(full.prep.is_none(), "prep step complete");
    assert_eq!(full.stage_work, 280, "100 s − 30 s prep at base rate");
    assert_eq!(full.revision, base.revision, "prep never bumps the revision");
    assert!(full.last_scar.is_none());

    let partial = advvf(&base, 15_000, vfront(32, FrontWeather::Ashfall));
    let prep = partial.prep.as_ref().expect("load step pending");
    assert_eq!(prep.weather, FrontWeather::Ashfall);
    assert_eq!(prep.ms_done, 15_000);
    assert_eq!(partial.stage_work, 0, "work resumes only after the prep");

    let again = advvf(&partial, 15_000, vfront(33, FrontWeather::Ashfall));
    assert!(again.prep.is_none(), "step completed, never restarted");
    assert_eq!(again.stage_work, 0, "the whole 30 s went to the load step");
    assert_eq!(again.revision, base.revision);
}

#[test]
fn volcano_unsupported_fronts_are_neutral_and_emberfall_never_arrives() {
    let mid = advv(&to_vstage(1), 45_000);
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

    for (i, w) in [FrontWeather::Rain, FrontWeather::Lavarain]
        .into_iter()
        .enumerate()
    {
        let s = advvf(&mid, 100_000, vfront(50 + i as u64, w));
        assert_eq!(vprogress(&s), calm_progress, "{w:?} neutral outside AUTUMN");
    }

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
    let s = advvf(&vgenesis(), 100_000, vfront(7, FrontWeather::Storm));
    assert_eq!(s.revision, 1);
    assert_eq!(s.last_scar.as_ref().unwrap().id, "scar:1:1");
    assert_eq!(s.stage_work, 160, "10 s of band work after the 90 s repair");

    let s = advvf(&s, 100_000, vfront(7, FrontWeather::Storm));
    assert_eq!(s.phase, Phase::Working);
    assert_eq!(
        s.last_change.as_ref().unwrap().kind,
        super::ChangeKind::Stage,
        "the bump is the band-completed stage, not a second repair"
    );
    assert_eq!(s.last_scar.as_ref().unwrap().id, "scar:1:1", "scar unchanged");
    assert_eq!(s.stage, 1, "spring completed on elapsed, storm did not re-damage");

    let s2 = advvf(&s, 100_000, vfront(8, FrontWeather::Storm));
    assert_eq!(s2.phase, Phase::Working);
    assert_eq!(s2.revision, 3);
    assert_eq!(s2.last_scar.as_ref().unwrap().id, "scar:1:3");

    let mut s3 = vgenesis();
    for id in 100..120 {
        s3 = advvf(&s3, 1_000, vfront(id, FrontWeather::Rain));
    }
    assert_eq!(s3.applied_fronts.len(), super::FRONT_ID_RING);
}

#[test]
fn volcano_chunk_invariance_with_identical_front_coverage() {
    let chunks = [60_000u64, 7, 123_451, 500_000, 1_251_542];
    let total: u64 = chunks.iter().sum();
    assert_eq!(total, 1_935_000, "a full calm cycle incl. the wrap");

    let large = advv(&vgenesis(), total);
    let mut small = vgenesis();
    for c in chunks {
        small = advv(&small, c);
    }
    assert_eq!(large, small);
    assert!(large.last_shelf.is_some(), "the wrap landed in both traces");

    let lava = vfront(22, FrontWeather::Lavarain);
    let large = advvf(&vgenesis(), total, lava);
    let mut small = vgenesis();
    for c in chunks {
        small = advvf(&small, c, lava);
    }
    assert_eq!(large, small);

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
    let p = vprofile();
    let capped = advv(&vgenesis(), u64::MAX / 2);
    assert_eq!(capped, advv(&vgenesis(), p.max_gap_ms()), "excess discarded");

    let s = advv(&vgenesis(), p.max_gap_ms());
    assert_eq!(
        (s.cycle, s.stage, s.stage_work, s.pieces, s.revision),
        (2, 1, 180, 10, 6)
    );
    assert_eq!(s.phase, Phase::Working);
    let shelf = s.last_shelf.as_ref().expect("shelf from the capped gap");
    assert_eq!((shelf.cycle, shelf.channel.as_str()), (1, "TONGUE_EAST"));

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
    let p = vprofile();
    let mut s = vgenesis();
    let expected: [&str; 6] = [
        "TONGUE_EAST",
        "TONGUE_EAST",
        "TONGUE_SOUTH",
        "TONGUE_WEST",
        "TONGUE_EAST",
        "TONGUE_SOUTH",
    ];
    for (i, want) in expected.into_iter().enumerate() {
        let ending_cycle = s.cycle;
        s = to_renewal(&s);
        let shelf = s.last_shelf.as_ref().expect("shelf on every wrap");
        assert_eq!(shelf.cycle, ending_cycle, "wrap {i}: cooled cycle");
        assert_eq!(shelf.channel, want, "wrap {i}: channel rotation");
        assert_eq!(shelf.id, format!("shelf:{}:{}", ending_cycle, s.revision));
        let current = renewed_module(&p, s.cycle);
        assert_eq!(
            (shelf.channel.as_str(), current),
            (want, renewed_module(&p, ending_cycle + 1))
        );
    }
    let json = serde_json::to_string(&s).expect("serialize");
    assert!(json.len() < 4_000, "state stayed bounded: {} bytes", json.len());
    assert_eq!(s.cycle, 7);
}

#[test]
fn volcano_hold_is_not_interrupted_and_shelf_survives_the_wrap() {
    let p = vprofile();
    let mut s = advv(&vgenesis(), p.cycle_work_ms());
    assert_eq!(s.phase, Phase::Holding);
    let before = s.revision;
    s = advvf(&s, 60_000, vfront(11, FrontWeather::Storm));
    assert_eq!(s.phase, Phase::Holding, "quiet hold is not interrupted");
    assert_eq!(s.revision, before, "no damage during the hold");
    assert!(s.last_scar.is_none());
    assert!(s.applied_fronts.contains(&11), "front identity still recorded");
    s = advv(&s, p.hold_ms - 60_000);
    assert_eq!((s.phase, s.cycle), (Phase::Working, 2));
    let shelf = s.last_shelf.as_ref().expect("shelf after the quiet hold");
    assert_eq!((shelf.cycle, shelf.channel.as_str()), (1, "TONGUE_EAST"));
    assert!(s.last_scar.is_none(), "the hold storm left no scar");
}
