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

/// worm#293: the wire carries the rolled-stage completion signal — null
/// before the first roll, an object after; a pre-#293 v2 blob (the key
/// removed) parses as None. Additive serde-default: LANDMARK_VERSION and
/// CHECKPOINT_VERSION stay put (no bump).
#[test]
fn landmark_wire_carries_stage_complete_signal_and_pre_293_blobs_parse() {
    // Null before the first roll (young world: genesis, no stage done).
    let mut young = World::new("CYBER", 7, 0, 0);
    for t in 1..=20u64 {
        young.advance_to(t * TICK_MS);
    }
    assert!(young.landmark_wire()["last_stage_complete"].is_null());

    // After the first non-final roll the wire carries the signal. Calm
    // reducer drive (same fixture style as place_one_unit_before_boundary):
    // FOUNDATION completes at the measured 90 s boundary.
    let mut w = World::new("CYBER", 1337, 0, 1_000);
    let profile = landmark::landmark_profile_for("CYBER").expect("CYBER profile");
    let s = landmark::advance(
        &landmark::genesis(&profile, "CYBER", w.seed),
        &profile,
        90_000,
        None,
    );
    assert_eq!(s.stage, 1, "fixture: FOUNDATION rolled");
    w.living.landmark = Some(s);
    let wire = w.landmark_wire();
    assert_eq!(
        wire["last_stage_complete"],
        serde_json::json!({ "stage": "FOUNDATION", "cycle": 1 })
    );
    // The snapshot exposes the same block under living.landmark.
    let snap = w.snapshot(0, "ok");
    assert_eq!(snap["living"]["landmark"], wire);

    // Pre-#293 blob: the key removed parses with None; version stays 2.
    let mut blob: serde_json::Value =
        serde_json::from_str(&w.to_checkpoint().unwrap()).unwrap();
    let lm = blob["living"]["landmark"].as_object_mut().unwrap();
    assert!(
        lm.contains_key("last_stage_complete"),
        "the fixture blob must carry the new key"
    );
    lm.remove("last_stage_complete");
    let parsed = World::from_checkpoint(&blob.to_string()).expect("pre-#293 v2 blob parses");
    let plm = parsed.living.landmark.as_ref().expect("landmark survives");
    assert_eq!(plm.version, landmark::LANDMARK_VERSION);
    assert!(plm.last_stage_complete.is_none());
    // Everything else survives the missing field.
    let mut kept = plm.clone();
    kept.last_stage_complete = w.living.landmark.as_ref().unwrap().last_stage_complete.clone();
    assert_eq!(kept, *w.living.landmark.as_ref().unwrap());
}

/// Warm vs cold: a world reloaded from a checkpoint and recovered through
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
#[test]
fn front_wholly_between_polls_is_captured_once() {
    let mut w = World::new("CYBER", 1337, 0, 1_000);
    // Inject before any proposal can fire (first delay ≥ 70 ticks) and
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

/// Deterministic clock fixture: place the landmark one work unit short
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
