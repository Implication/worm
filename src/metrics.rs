//! Per-brain-version counters and the Prometheus text exposition for
//! `/metrics`.
//!
//! Counters are cumulative per pod (a restart zeroes them — Grafana panels
//! use `rate()`/`increase()`, which handle counter resets). Every brain
//! metric carries a `brain_version` label so the A/B comparison panels can
//! split by version; `worm_config_challenger_share` exposes the live traffic
//! split so a dashboard can show which policy produced the data.

use std::sync::atomic::{AtomicU64, Ordering};

use crate::arena::VersionStats;
use crate::versions::{self, NAMES};

/// Autopilot inference steps served through POST /api/step, per version.
pub static STEP_TOTAL: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];
/// Arena games completed, per version.
pub static ARENA_GAMES: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];
/// Arena ticks played (snake moves), per version.
pub static ARENA_TICKS: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];
/// Arena apples eaten, per version — the promotion metric's numerator.
pub static ARENA_APPLES: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];
/// Arena deaths (games ended by collision), per version.
pub static ARENA_DEATHS: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];
/// Arena score points (+10/apple, UI scoring), per version.
pub static ARENA_SCORE: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];

fn idx(name: &str) -> usize {
    versions::version_id(name).unwrap_or(0)
}

fn load_all(arr: &[AtomicU64; 2]) -> [u64; 2] {
    [
        arr[0].load(Ordering::Relaxed),
        arr[1].load(Ordering::Relaxed),
    ]
}

/// Record one completed arena game into the per-version counters.
pub fn record_game(name: &str, ticks: u64, apples: u64, score: u64, died: bool) {
    let i = idx(name);
    ARENA_GAMES[i].fetch_add(1, Ordering::Relaxed);
    ARENA_TICKS[i].fetch_add(ticks, Ordering::Relaxed);
    ARENA_APPLES[i].fetch_add(apples, Ordering::Relaxed);
    ARENA_SCORE[i].fetch_add(score, Ordering::Relaxed);
    if died {
        ARENA_DEATHS[i].fetch_add(1, Ordering::Relaxed);
    }
}

/// Record one /api/step inference for the version that served it.
pub fn record_step(name: &str) {
    STEP_TOTAL[idx(name)].fetch_add(1, Ordering::Relaxed);
}

/// Current per-version arena stats straight from the counters (for
/// GET /api/arena and the average gauges).
pub fn stats_snapshot() -> [VersionStats; 2] {
    let games = load_all(&ARENA_GAMES);
    let ticks = load_all(&ARENA_TICKS);
    let apples = load_all(&ARENA_APPLES);
    let deaths = load_all(&ARENA_DEATHS);
    let score = load_all(&ARENA_SCORE);
    [
        VersionStats {
            games: games[0],
            ticks: ticks[0],
            apples: apples[0],
            deaths: deaths[0],
            score: score[0],
        },
        VersionStats {
            games: games[1],
            ticks: ticks[1],
            apples: apples[1],
            deaths: deaths[1],
            score: score[1],
        },
    ]
}

/// Render the full Prometheus text exposition (0.0.4).
pub fn render(challenger_share: u8, share_source: &str) -> String {
    let snap = stats_snapshot();
    let mut out = String::with_capacity(2048);

    counter(
        &mut out,
        "worm_step_total",
        "Autopilot inference steps served per brain version (POST /api/step).",
        &load_all(&STEP_TOTAL),
    );
    counter(
        &mut out,
        "worm_arena_games_total",
        "Arena games completed per brain version.",
        &load_all(&ARENA_GAMES),
    );
    counter(
        &mut out,
        "worm_arena_ticks_total",
        "Arena snake ticks played per brain version.",
        &load_all(&ARENA_TICKS),
    );
    counter(
        &mut out,
        "worm_arena_apples_total",
        "Arena apples eaten per brain version.",
        &load_all(&ARENA_APPLES),
    );
    counter(
        &mut out,
        "worm_arena_deaths_total",
        "Arena games ended by collision per brain version.",
        &load_all(&ARENA_DEATHS),
    );
    counter(
        &mut out,
        "worm_arena_score_total",
        "Arena score points (+10 per apple) per brain version.",
        &load_all(&ARENA_SCORE),
    );

    gauge(
        &mut out,
        "worm_arena_avg_survival_ticks",
        "Mean ticks survived per game, cumulative.",
        |s| s.avg_survival_ticks(),
        &snap,
    );
    gauge(
        &mut out,
        "worm_arena_avg_score",
        "Mean score points per game, cumulative.",
        |s| s.avg_score(),
        &snap,
    );
    gauge(
        &mut out,
        "worm_arena_apples_per_game",
        "Mean apples per game, cumulative — the promotion comparison metric.",
        |s| s.apples_per_game(),
        &snap,
    );

    out.push_str("# HELP worm_config_challenger_share Live traffic split: percent of un-hinted traffic routed to the challenger brain.\n");
    out.push_str("# TYPE worm_config_challenger_share gauge\n");
    out.push_str(&format!(
        "worm_config_challenger_share {}\n",
        challenger_share
    ));
    out.push_str("# HELP worm_config_share_source_info Effective-split source one-hot (override | manifest-variables | code-default).\n");
    out.push_str("# TYPE worm_config_share_source_info gauge\n");
    for src in ["override", "manifest-variables", "code-default"] {
        let v = u8::from(src == share_source);
        out.push_str(&format!(
            "worm_config_share_source_info{{source=\"{}\"}} {}\n",
            src, v
        ));
    }

    out
}

fn counter(out: &mut String, name: &str, help: &str, values: &[u64; 2]) {
    out.push_str(&format!("# HELP {name} {help}\n# TYPE {name} counter\n"));
    for (i, name_v) in NAMES.iter().enumerate() {
        out.push_str(&format!(
            "{name}{{brain_version=\"{}\"}} {}\n",
            name_v, values[i]
        ));
    }
}

fn gauge(
    out: &mut String,
    name: &str,
    help: &str,
    f: fn(&VersionStats) -> f64,
    snap: &[VersionStats; 2],
) {
    out.push_str(&format!("# HELP {name} {help}\n# TYPE {name} gauge\n"));
    for (i, name_v) in NAMES.iter().enumerate() {
        out.push_str(&format!(
            "{name}{{brain_version=\"{}\"}} {:.3}\n",
            name_v,
            f(&snap[i])
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn render_contains_every_series_and_label() {
        let body = render(10, "code-default");
        for series in [
            "worm_step_total",
            "worm_arena_games_total",
            "worm_arena_ticks_total",
            "worm_arena_apples_total",
            "worm_arena_deaths_total",
            "worm_arena_score_total",
            "worm_arena_avg_survival_ticks",
            "worm_arena_avg_score",
            "worm_arena_apples_per_game",
            "worm_config_challenger_share",
        ] {
            assert!(body.contains(series), "missing series {series}");
        }
        for v in NAMES {
            assert!(
                body.contains(&format!("brain_version=\"{v}\"")),
                "missing label value {v}"
            );
        }
        assert!(body.contains("worm_config_challenger_share 10\n"));
        assert!(body.contains("source=\"code-default\"} 1\n"));
        assert!(body.contains("source=\"override\"} 0\n"));
        // Every series carries HELP+TYPE lines (Prometheus text format).
        assert!(body.lines().filter(|l| l.starts_with("# TYPE")).count() >= 10);
    }

    #[test]
    fn render_reflects_share_source() {
        let body = render(100, "override");
        assert!(body.contains("worm_config_challenger_share 100\n"));
        assert!(body.contains("source=\"override\"} 1\n"));
        assert!(body.contains("source=\"manifest-variables\"} 0\n"));
    }

    #[test]
    fn recorders_increment_the_right_version() {
        let hi = versions::version_id(crate::versions::CHAMPION).unwrap();
        let before_step = STEP_TOTAL[hi].load(Ordering::Relaxed);
        let before = stats_snapshot();
        record_game(crate::versions::CHALLENGER, 100, 5, 50, true);
        record_step(crate::versions::CHAMPION);
        let after = stats_snapshot();
        let ci = versions::version_id(crate::versions::CHALLENGER).unwrap();
        assert_eq!(after[ci].games, before[ci].games + 1);
        assert_eq!(after[ci].ticks, before[ci].ticks + 100);
        assert_eq!(after[ci].apples, before[ci].apples + 5);
        assert_eq!(after[ci].score, before[ci].score + 50);
        assert_eq!(after[ci].deaths, before[ci].deaths + 1);
        assert_eq!(after[hi].games, before[hi].games);
        assert_eq!(STEP_TOTAL[hi].load(Ordering::Relaxed), before_step + 1);
    }

    #[test]
    fn averages_are_zero_before_any_game() {
        let s = VersionStats::default();
        assert_eq!(s.avg_survival_ticks(), 0.0);
        assert_eq!(s.avg_score(), 0.0);
        assert_eq!(s.apples_per_game(), 0.0);
        let s2 = VersionStats {
            games: 4,
            ticks: 100,
            apples: 8,
            deaths: 1,
            score: 80,
        };
        assert_eq!(s2.avg_survival_ticks(), 25.0);
        assert_eq!(s2.avg_score(), 20.0);
        assert_eq!(s2.apples_per_game(), 2.0);
    }
}
