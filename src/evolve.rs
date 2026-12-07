//! HTTP glue for the neuroevolution arena (worm #4).
//!
//! The pure evolution logic (arena sim, GA, generation state) lives in the
//! `evolve-core` crate; this module owns the Spin-facing pieces: the population
//! state, the live-weight swap that `/api/step` reads, and the JSON payloads
//! the UI renders (leaderboard, chart history, ghost replay path, best-brain
//! export).
//!
//! Spin components are request-driven — wasm32 has no background scheduler —
//! so every `GET /api/evolve/status` poll advances evolution by exactly one
//! generation (bounded work: 50 brains x 300 ticks). The UI polls every 1.5 s,
//! and a plain `curl` cron can poll too; that is how the generation loop runs
//! unattended without a browser open.

use crate::{brains, json, stats};
use evolve_core::arena::EvolveState;
use evolve_core::ga;
use spin_sdk::http::Response;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// Seed of the first evolution run. Each Reset advances a counter, so resets
/// are fresh populations but reproducible in sequence.
const BASE_SEED: u64 = 0xC0FF_EE04;

static STATE: Mutex<Option<EvolveState>> = Mutex::new(None);
static RESETS: AtomicU64 = AtomicU64::new(0);

/// Live autopilot weights served by `/api/step`. Generation 0 == the embedded
/// trained weights; every completed generation swaps in its champion brain.
/// Weights stay flat embedded-JSON-shaped arrays — the inference path itself
/// is unchanged, evolution just swaps which numbers are live.
struct Live {
    weights: brains::AutoWeights,
    generation: u32,
}
static LIVE: Mutex<Live> = Mutex::new(Live {
    weights: brains::EMBEDDED_AUTO,
    generation: 0,
});

fn state() -> std::sync::MutexGuard<'static, Option<EvolveState>> {
    let mut guard = STATE.lock().unwrap();
    if guard.is_none() {
        *guard = Some(EvolveState::new(BASE_SEED));
    }
    guard
}

/// Autopilot action from the LIVE weights (evolution swaps these in place).
pub fn live_step(sensors: &[f32; 8]) -> (usize, [f32; 3]) {
    LIVE.lock().unwrap().weights.step(sensors)
}

/// Evaluate + breed one generation, then swap the champion into the live weights.
fn advance_once() {
    let champ = {
        let mut guard = state();
        guard.as_mut().unwrap().advance()
    }; // STATE released before LIVE is taken (lock order: STATE -> LIVE)
    let mut live = LIVE.lock().unwrap();
    live.weights = brains::AutoWeights {
        w1: champ.brain.w1,
        b1: champ.brain.b1,
        w2: champ.brain.w2,
        b2: champ.brain.b2,
    };
    live.generation = champ.gen;
}

fn formula() -> String {
    format!(
        "fitness = {} * apples_eaten + survival_ticks (episode capped at {} ticks)",
        evolve_core::sim::APPLE_VALUE,
        evolve_core::sim::MAX_TICKS
    )
}

fn status_payload() -> Response<String> {
    let (gen, pop, seed, hist, board, champ, atb) = {
        let guard = state();
        let st = guard.as_ref().unwrap();
        let hist: Vec<serde_json::Value> = st
            .history()
            .iter()
            .map(|r| {
                serde_json::json!({
                    "gen": r.gen, "best": r.best, "avg": r.avg,
                    "apples": r.best_apples, "ticks": r.best_ticks
                })
            })
            .collect();
        let board: Vec<serde_json::Value> = st
            .leaderboard(10)
            .iter()
            .enumerate()
            .map(|(rank, (_, o))| {
                serde_json::json!({
                    "rank": rank + 1, "fitness": o.fitness,
                    "apples": o.apples, "ticks": o.ticks,
                    "elite": rank < ga::ELITE
                })
            })
            .collect();
        let champ = st
            .champion()
            .map(|c| serde_json::json!({"generation": c.gen, "fitness": c.fitness, "apples": c.apples, "ticks": c.ticks}));
        let atb = st
            .all_time_best()
            .map(|c| serde_json::json!({"generation": c.gen, "fitness": c.fitness, "apples": c.apples, "ticks": c.ticks}));
        (st.generation(), st.population(), st.seed(), hist, board, champ, atb)
    };
    let live_gen = LIVE.lock().unwrap().generation;
    json(200, serde_json::json!({
        "generation": gen,
        "population": pop,
        "epoch_seed": seed,
        "formula": formula(),
        "arena": {
            "walls": "WRAP",
            "obstacles": "CLEAR",
            "food": evolve_core::arena::ARENA_FOOD,
            "turbo": true
        },
        "latest_champion": champ,
        "all_time_best": atb,
        "live_weights_generation": live_gen,
        "history": hist,
        "leaderboard": board,
        "note": "each status poll advances evolution by one generation (Spin is request-driven; the UI polls every 1.5 s — a curl cron works too)"
    }))
}

/// GET /api/evolve/status — poll surface: advances one generation, returns
/// generation, best fitness, chart history, and the current leaderboard.
pub fn status() -> Response<String> {
    stats::bump(&stats::EVOLVE);
    advance_once();
    status_payload()
}

/// POST /api/evolve/advance — explicit "run one generation now" (UI button).
pub fn advance() -> Response<String> {
    stats::bump(&stats::EVOLVE);
    advance_once();
    status_payload()
}

/// POST /api/evolve/reset — fresh population; optional {"seed": n} body for a
/// deterministic run. Live weights revert to the embedded trained weights.
pub fn reset(body: &[u8]) -> Response<String> {
    stats::bump(&stats::EVOLVE);
    let seed = serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.get("seed").and_then(|s| s.as_u64()))
        .unwrap_or_else(|| {
            let n = RESETS.fetch_add(1, Ordering::Relaxed);
            BASE_SEED.wrapping_add(n + 1)
        });
    {
        let mut guard = state();
        guard.as_mut().unwrap().reset(seed);
    }
    {
        // Scope the LIVE guard: status_payload() locks LIVE again, and the
        // wasm std Mutex is not reentrant (recursive lock => panic).
        let mut live = LIVE.lock().unwrap();
        live.weights = brains::EMBEDDED_AUTO;
        live.generation = 0;
    }
    status_payload()
}

/// GET /api/evolve/ghost — best brain of the latest completed generation:
/// fitness stats + head-position path for the UI's ghost replay overlay.
pub fn ghost() -> Response<String> {
    stats::bump(&stats::EVOLVE);
    let guard = state();
    let st = guard.as_ref().unwrap();
    match st.champion() {
        Some(c) => json(200, serde_json::json!({
            "generation": c.gen,
            "fitness": c.fitness,
            "apples": c.apples,
            "ticks": c.ticks,
            "path": c.path.iter().map(|&(x, y)| serde_json::json!([x, y])).collect::<Vec<_>>()
        })),
        None => json(200, serde_json::json!({
            "generation": 0, "fitness": 0, "apples": 0, "ticks": 0, "path": [],
            "note": "no completed generation yet — poll /api/evolve/status"
        })),
    }
}

/// GET /api/evolve/live — the currently-live autopilot weights (the UI drives
/// its in-browser pilot with these when the evolved-pilot toggle is on).
pub fn live() -> Response<String> {
    stats::bump(&stats::EVOLVE);
    let live = LIVE.lock().unwrap();
    let w = &live.weights;
    json(200, serde_json::json!({
        "generation": live.generation,
        "weights": {
            "w1": w.w1.to_vec(), "b1": w.b1.to_vec(),
            "w2": w.w2.to_vec(), "b2": w.b2.to_vec()
        }
    }))
}

/// GET /api/evolve/best — all-time best brain as an exportable JSON download
/// (pairs with the brain-card export work).
pub fn best_export() -> Response<String> {
    stats::bump(&stats::EVOLVE);
    let guard = state();
    let st = guard.as_ref().unwrap();
    match st.all_time_best() {
        Some(c) => {
            let body = serde_json::to_string(&serde_json::json!({
                "brain": "worm-lab autopilot (evolved)",
                "architecture": {"in": 8, "hidden": 12, "out": 3, "actions": ["straight", "left", "right"]},
                "generation": c.gen,
                "fitness": c.fitness,
                "apples": c.apples,
                "ticks": c.ticks,
                "formula": formula(),
                "weights": {
                    "w1": c.brain.w1.to_vec(), "b1": c.brain.b1.to_vec(),
                    "w2": c.brain.w2.to_vec(), "b2": c.brain.b2.to_vec()
                }
            }))
            .unwrap();
            let filename = format!("worm-brain-gen{}-f{}.json", c.gen, c.fitness as i32);
            Response::builder()
                .status(200)
                .header("content-type", "application/json")
                .header("access-control-allow-origin", "*")
                .header("content-disposition", format!("attachment; filename=\"{filename}\""))
                .body(body)
                .unwrap()
        }
        None => json(404, serde_json::json!({
            "error": "no evolved brain yet — poll /api/evolve/status first"
        })),
    }
}