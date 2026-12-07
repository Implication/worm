//! Worm Lab brains as a Spin HTTP component.
//! The two trained MLPs (autopilot + environment director) behind a JSON API,
//! plus the original game UI, a batch compare endpoint, a self-test, request
//! stats, and a rolling prompt board.
use http_body_util::BodyExt;
use spin_sdk::http::{IntoResponse, Request, Response, StatusCode};
use spin_sdk::http_service;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

mod adversary;
mod brains;
mod weights;

const UI: &str = include_str!("../ui/index.html");
const HEADS: [(&str, &[&str]); 5] = [
    ("speed", &["SLOW", "NORMAL", "TURBO"]),
    ("theme", &["CYBER", "MATRIX", "GARDEN", "VOLCANO"]),
    ("walls", &["SOLID", "WRAP"]),
    ("obstacles", &["CLEAR", "MAZE"]),
    ("food", &["SINGLE", "FEAST", "FRENZY"]),
];
/// Curated prompts + expected head indices, straight from the build script.
const CURATED: [(&str, [usize; 5]); 8] = [
    ("cyberpunk neon turbo with a feast of apples and wrap walls", [2, 0, 1, 0, 1]),
    ("slow peaceful garden with rock obstacles and single apple", [0, 2, 0, 1, 0]),
    ("volcano lava maze with solid walls and turbo speed", [2, 3, 0, 1, 0]),
    ("matrix hacker terminal with food frenzy and portal wrap edges", [1, 1, 1, 0, 2]),
    ("make it super fast neon arcade with tons of apples and no walls", [2, 0, 1, 0, 2]),
    ("calm zen nature forest with open flat board and one apple", [0, 2, 1, 0, 0]),
    ("fire inferno dungeon with barriers and rapid overdrive", [2, 3, 0, 1, 1]),
    ("retro green code mode steady speed classic", [1, 1, 0, 0, 0]),
];
const SELFTEST_SENSORS: [([f32; 8], usize); 3] = [
    ([1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0], 1),
    ([0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0], 2),
    ([1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0], 0),
];

mod stats {
    use std::sync::atomic::{AtomicUsize, Ordering};
    pub static TOTAL: AtomicUsize = AtomicUsize::new(0);
    pub static STEP: AtomicUsize = AtomicUsize::new(0);
    pub static DIRECTOR: AtomicUsize = AtomicUsize::new(0);
    pub static COMPARE: AtomicUsize = AtomicUsize::new(0);
    pub static PROMPT_SAVE: AtomicUsize = AtomicUsize::new(0);
    pub static PROMPT_GET: AtomicUsize = AtomicUsize::new(0);
    pub static META: AtomicUsize = AtomicUsize::new(0);
    pub static SELFTEST: AtomicUsize = AtomicUsize::new(0);
    pub static STATS: AtomicUsize = AtomicUsize::new(0);
    pub static ADVERSARY: AtomicUsize = AtomicUsize::new(0);
    pub static HTML: AtomicUsize = AtomicUsize::new(0);
    pub static OTHER: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(c: &AtomicUsize) { c.fetch_add(1, Ordering::Relaxed); }
}
static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Server-side adversarial director state (issue #5): the API flag, the live
/// bandit policy, and the reported generation history. The browser game runs
/// its own mirrored copy; API consumers drive this one through
/// /api/adversarial{,/decide,/observe,/simulate}.
struct AdvServer {
    enabled: bool,
    policy: adversary::Policy,
    history: Vec<adversary::GenRecord>,
    placed: usize,
    blocked: usize,
    /// Guardrail violations observed — must stay 0 forever.
    violations: usize,
}
impl AdvServer {
    const fn new() -> Self {
        AdvServer {
            enabled: false,
            policy: adversary::Policy::new(),
            history: Vec::new(),
            placed: 0,
            blocked: 0,
            violations: 0,
        }
    }
}
static ADV_STATE: Mutex<AdvServer> = Mutex::new(AdvServer::new());
const ADV_HISTORY_CAP: usize = 200;

#[http_service]
async fn handle(req: Request) -> anyhow::Result<impl IntoResponse> {
    stats::TOTAL.fetch_add(1, Ordering::Relaxed);
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    match (method.as_str(), path.as_str()) {
        ("GET", "/") | ("GET", "/index.html") => {
            stats::bump(&stats::HTML);
            Ok(html(&with_banner(UI)))
        }
        ("GET", "/healthz") => Ok(json(200, serde_json::json!({"status": "ok", "app": "worm-lab-spin"}))),
        ("GET", "/api") => {
            stats::bump(&stats::HTML);
            Ok(html(API_PAGE))
        }
        ("GET", "/api/meta") => {
            stats::bump(&stats::META);
            Ok(json(200, serde_json::json!({
                "app": "worm-lab-spin",
                "kind": "spin http component (wasm32-wasip2)",
                "brains": {
                    "autopilot": {"in": 8, "hidden": 12, "out": 3, "actions": ["straight", "left", "right"]},
                    "director": {"in": 128, "hidden": 16, "logits": 14,
                        "heads": HEADS.iter().map(|(n, v)| serde_json::json!({"head": n, "values": v})).collect::<Vec<_>>()},
                    "adversarial_director": {
                        "kind": "linear bandit over placement actions",
                        "actions": adversary::ACTION_LABELS,
                        "features": adversary::FEATURE_LABELS,
                        "reward": "zero-sum: windowed r = -(worm score delta) per apple eaten + crash bonus when the worm's run ends",
                        "guardrails": {"min_safe_dist_chebyshev": adversary::MIN_SAFE_DIST, "max_rocks": adversary::MAX_ROCKS}
                    }
                },
                "endpoints": [
                    "GET /            game UI (wasm runs in your browser)",
                    "GET /healthz     liveness",
                    "GET /api         this page",
                    "GET /api/meta    model card",
                    "POST /api/step   {sensors:[8]} -> {action,label,probs}",
                    "POST /api/director {text} -> {speed,theme,walls,obstacles,food}",
                    "POST /api/director/compare {texts:[..]} -> [patches]",
                    "GET /api/adversarial           adversarial mode state + guardrails + policy",
                    "POST /api/adversarial          {adversarial:bool, reset?:bool} -> toggle the mode flag",
                    "POST /api/adversarial/decide   {features:[8]} -> {action,label,q,eps}",
                    "POST /api/adversarial/observe  {action,reward,features:[8]} -> policy update",
                    "POST /api/adversarial/simulate {generations?,seed?,adapt_pilot?} -> chart series + improvement verdict",
                    "GET /api/selftest  curated-prompt + sensor parity + adversarial guardrail/improvement probes",
                    "GET /api/stats   in-component request counters",
                    "POST /api/prompt  {text} -> append to prompt board",
                    "GET /api/prompt   last 10 prompt-board entries"
                ],
                "provenance": "weights ported from build_worm_wasm.py (seeds 7 and 123)"
            })))
        }
        ("POST", "/api/step") => {
            stats::bump(&stats::STEP);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let sensors = parse_sensors(&v)?;
            let (action, probs) = brains::step(&sensors);
            let label = ["straight", "left", "right"][action];
            Ok(json(200, serde_json::json!({"action": action, "label": label, "probs": probs})))
        }
        ("POST", "/api/director") => {
            stats::bump(&stats::DIRECTOR);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let text = v.get("text").and_then(|t| t.as_str()).unwrap_or("");
            Ok(json(200, director_patch(text)))
        }
        ("POST", "/api/director/compare") => {
            stats::bump(&stats::COMPARE);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let texts = v.get("texts").and_then(|t| t.as_array()).ok_or_else(|| anyhow::anyhow!("missing texts array"))?;
            if texts.len() > 8 { anyhow::bail!("compare accepts at most 8 texts"); }
            let mut out = Vec::new();
            for t in texts {
                let text = t.as_str().unwrap_or("");
                let mut p = director_patch(text);
                if let Some(obj) = p.as_object_mut() { obj.insert("text".into(), serde_json::json!(text)); }
                out.push(p);
            }
            Ok(json(200, serde_json::Value::Array(out)))
        }
        ("GET", "/api/adversarial") => {
            stats::bump(&stats::ADVERSARY);
            Ok(json(200, adversarial_state_json()))
        }
        ("POST", "/api/adversarial") => {
            stats::bump(&stats::ADVERSARY);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let enabled = v.get("adversarial").and_then(|a| a.as_bool());
            let enabled = match enabled {
                Some(b) => b,
                None => anyhow::bail!("missing or non-boolean \"adversarial\" flag"),
            };
            let reset = v.get("reset").and_then(|r| r.as_bool()).unwrap_or(false);
            let mut st = ADV_STATE.lock().unwrap();
            st.enabled = enabled;
            if reset {
                st.policy = adversary::Policy::new();
                st.history.clear();
                st.placed = 0;
                st.blocked = 0;
                st.violations = 0;
            }
            Ok(json(200, serde_json::json!({"adversarial": st.enabled, "reset": reset})))
        }
        ("POST", "/api/adversarial/decide") => {
            stats::bump(&stats::ADVERSARY);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let feats = parse_adv_features(&v)?;
            let mut st = ADV_STATE.lock().unwrap();
            let (action, explored) = st.policy.choose(&mut adversary::Rng::new(0x5EED), &feats);
            let q = st.policy.q_values(&feats);
            Ok(json(200, serde_json::json!({
                "action": action,
                "label": adversary::ACTION_LABELS[action],
                "explored": explored,
                "q": q,
                "eps": st.policy.eps
            })))
        }
        ("POST", "/api/adversarial/observe") => {
            stats::bump(&stats::ADVERSARY);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let action = v.get("action").and_then(|a| a.as_u64());
            let action = match action {
                Some(a) if (a as usize) < adversary::N_ACTIONS => a as usize,
                _ => anyhow::bail!("action must be 0..={}", adversary::N_ACTIONS - 1),
            };
            let reward = v.get("reward").and_then(|r| r.as_f64());
            let reward = match reward {
                Some(r) => r as f32,
                None => anyhow::bail!("missing or non-numeric \"reward\" (worm score delta, negated)"),
            };
            let feats = parse_adv_features(&v)?;
            let mut st = ADV_STATE.lock().unwrap();
            st.policy.observe_one(action, &feats, reward);
            // Each observe closes one reported generation: decay exploration
            // and keep a bounded history, mirroring observe_episode bookkeeping.
            st.policy.eps = (st.policy.eps * adversary::EPS_DECAY).max(adversary::EPS_FLOOR);
            let rec = adversary::GenRecord {
                gen: st.policy.generation,
                // Approximate: reward is clipped at -1.5, so very high scores
                // compress here. Callers charting exact scores should use
                // /api/adversarial/simulate series instead.
                score: ((-reward * 50.0).round().max(0.0)) as u32,
                ticks: 0,
                reward,
                fear_gain: 0.0,
                actions: {
                    let mut a = [0usize; adversary::N_ACTIONS];
                    a[action] = 1;
                    a
                },
                placed: 0,
                blocked: 0,
                min_place_dist: None,
            };
            st.history.push(rec);
            if st.history.len() > ADV_HISTORY_CAP {
                st.history.remove(0);
            }
            st.policy.generation += 1;
            Ok(json(200, serde_json::json!({
                "ok": true,
                "generation": st.policy.generation,
                "eps": st.policy.eps,
                "cum_reward": st.policy.cum_reward,
                "baseline": st.policy.baseline
            })))
        }
        ("POST", "/api/adversarial/simulate") => {
            stats::bump(&stats::ADVERSARY);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let generations = v.get("generations").and_then(|g| g.as_u64()).unwrap_or(30);
            if generations < 1 || generations > 200 {
                anyhow::bail!("generations must be 1..=200");
            }
            let seed = v.get("seed").and_then(|s| s.as_u64()).unwrap_or(7);
            let adapt_pilot = v.get("adapt_pilot").and_then(|a| a.as_bool()).unwrap_or(false);
            let report = adversary::run_sim(generations as u32, seed, adapt_pilot);
            Ok(json(200, sim_report_json(&report)))
        }
        ("POST", "/api/prompt") => {
            stats::bump(&stats::PROMPT_SAVE);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let text = v.get("text").and_then(|t| t.as_str()).ok_or_else(|| anyhow::anyhow!("missing text"))?;
            let mut patch = director_patch(text);
            if let Some(obj) = patch.as_object_mut() { obj.insert("text".into(), serde_json::json!(text)); }
            let mut board = PROMPTS.lock().unwrap();
            board.push(serde_json::to_string(&patch)?);
            if board.len() > 10 { board.remove(0); }
            Ok(json(201, serde_json::json!({"saved": true, "board_size": board.len()})))
        }
        ("GET", "/api/prompt") => {
            stats::bump(&stats::PROMPT_GET);
            let board = PROMPTS.lock().unwrap();
            let entries: Vec<serde_json::Value> = board.iter().filter_map(|s| serde_json::from_str(s).ok()).collect();
            Ok(json(200, serde_json::json!({"entries": entries})))
        }
        ("GET", "/api/selftest") => {
            stats::bump(&stats::SELFTEST);
            let mut prompts_ok = 0usize;
            let mut details = Vec::new();
            for (text, want) in CURATED {
                let got = brains::director(text);
                let ok = got == want;
                prompts_ok += ok as usize;
                details.push(serde_json::json!({"text": text, "want": want, "got": got, "ok": ok}));
            }
            let mut sensors_ok = 0usize;
            let mut sdetails = Vec::new();
            for (s, want) in SELFTEST_SENSORS {
                let (got, _) = brains::step(&s);
                let ok = got == want;
                sensors_ok += ok as usize;
                sdetails.push(serde_json::json!({"sensors": s, "want": want, "got": got, "ok": ok}));
            }
            Ok(json(200, serde_json::json!({
                "prompts": {"passed": prompts_ok, "total": CURATED.len()},
                "sensors": {"passed": sensors_ok, "total": SELFTEST_SENSORS.len()},
                "adversarial": adversarial_selftest(),
                "prompt_details": details,
                "sensor_details": sdetails
            })))
        }
        ("GET", "/api/stats") => {
            stats::bump(&stats::STATS);
            Ok(json(200, serde_json::json!({
                "total": stats::TOTAL.load(Ordering::Relaxed),
                "html": stats::HTML.load(Ordering::Relaxed),
                "step": stats::STEP.load(Ordering::Relaxed),
                "director": stats::DIRECTOR.load(Ordering::Relaxed),
                "compare": stats::COMPARE.load(Ordering::Relaxed),
                "adversary": stats::ADVERSARY.load(Ordering::Relaxed),
                "prompt_save": stats::PROMPT_SAVE.load(Ordering::Relaxed),
                "prompt_get": stats::PROMPT_GET.load(Ordering::Relaxed),
                "meta": stats::META.load(Ordering::Relaxed),
                "selftest": stats::SELFTEST.load(Ordering::Relaxed),
                "stats": stats::STATS.load(Ordering::Relaxed),
                "other": stats::OTHER.load(Ordering::Relaxed),
                "prompt_board": PROMPTS.lock().unwrap().len()
            })))
        }
        _ => {
            stats::bump(&stats::OTHER);
            Ok(json(404, serde_json::json!({"error": "not found", "path": path})))
        }
    }
}

const API_PAGE: &str = r#"<!doctype html><meta charset="utf-8"><title>Worm Lab Spin API</title>
<style>body{font-family:ui-monospace,monospace;background:#0f172a;color:#e6edf7;margin:2rem;line-height:1.6}
code{color:#22d3ee}a{color:#4ade80}h1{color:#22d3ee}</style>
<h1>Worm Lab Spin API</h1>
<p>The same brains the wasm ships with, served server-side. Try them:</p>
<ul>
<li><code>curl -X POST HOST/api/director -d '{"text":"volcano lava maze with solid walls and turbo speed"}'</code></li>
<li><code>curl -X POST HOST/api/step -d '{"sensors":[1,0,0,1,0,0,0,0]}'</code></li>
<li><code>curl -X POST HOST/api/director/compare -d '{"texts":["slow zen garden","turbo cyberpunk feast"]}'</code></li>
<li><code>curl HOST/api/adversarial</code> &middot; <code>curl -X POST HOST/api/adversarial -d '{"adversarial":true}'</code></li>
<li><code>curl -X POST HOST/api/adversarial/simulate -d '{"generations":30,"seed":7}'</code> &middot; add <code>"adapt_pilot":true</code> for the minimax dynamics</li>
<li><code>curl HOST/api/selftest</code> &middot; <code>curl HOST/api/meta</code> &middot; <code>curl HOST/api/stats</code></li>
<li><code>curl -X POST HOST/api/prompt -d '{"text":"matrix hacker terminal with food frenzy"}'</code> then <code>curl HOST/api/prompt</code></li>
</ul>
<p><a href="/">back to the game</a></p>
"#;

fn director_patch(text: &str) -> serde_json::Value {
    let idx = brains::director(text);
    let mut patch = serde_json::Map::new();
    for (i, (name, values)) in HEADS.iter().enumerate() {
        patch.insert(name.to_string(), serde_json::json!(values[idx[i]]));
    }
    serde_json::Value::Object(patch)
}

fn parse_adv_features(v: &serde_json::Value) -> anyhow::Result<[f32; adversary::N_FEATURES]> {
    let arr = v
        .get("features")
        .and_then(|s| s.as_array())
        .ok_or_else(|| anyhow::anyhow!("missing features array"))?;
    if arr.len() != adversary::N_FEATURES {
        anyhow::bail!(
            "features must have {} entries ({}), got {}",
            adversary::N_FEATURES,
            adversary::FEATURE_LABELS.join(","),
            arr.len()
        );
    }
    let mut out = [0.0f32; adversary::N_FEATURES];
    for (i, item) in arr.iter().enumerate() {
        out[i] = item
            .as_f64()
            .ok_or_else(|| anyhow::anyhow!("feature {} not a number", i))? as f32;
    }
    Ok(out)
}

fn gen_record_json(g: &adversary::GenRecord) -> serde_json::Value {
    serde_json::json!({
        "gen": g.gen,
        "score": g.score,
        "ticks": g.ticks,
        "reward": g.reward,
        "fear_gain": g.fear_gain,
        "actions": g.actions,
        "placed": g.placed,
        "blocked": g.blocked,
        "min_place_dist": g.min_place_dist
    })
}

fn adversarial_state_json() -> serde_json::Value {
    let st = ADV_STATE.lock().unwrap();
    serde_json::json!({
        "adversarial": st.enabled,
        "mode": "adversarial-director",
        "description": "The director opposes the worm: placement actions learned from worm outcomes with zero-sum reward r = -(worm score delta). Every placement passes fairness guardrails.",
        "actions": (0..adversary::N_ACTIONS).map(|a| serde_json::json!({
            "action": a,
            "label": adversary::ACTION_LABELS[a],
            "desc": match a {
                0 => "spawn a hazard in the worm's forward cone",
                1 => "bait an apple near the head at a risky spot",
                2 => "block the most-connected corridor, biased toward the worm's path",
                _ => "conserve — place nothing this tick"
            }
        })).collect::<Vec<_>>(),
        "features": adversary::FEATURE_LABELS,
        "guardrails": {
            "min_safe_dist_chebyshev": adversary::MIN_SAFE_DIST,
            "max_rocks": adversary::MAX_ROCKS,
            "act_every_ticks": adversary::ADV_INTERVAL,
            "winnability": "head-escape + food-reachability BFS; unwinnable placements are rejected, never forced"
        },
        "policy": {
            "eps": st.policy.eps,
            "generation": st.policy.generation,
            "cum_reward": st.policy.cum_reward,
            "baseline": st.policy.baseline,
            "action_counts": st.policy.action_counts
        },
        "totals": {
            "placed": st.placed,
            "blocked_by_guardrail": st.blocked,
            "guardrail_violations": st.violations
        },
        "history": st.history.iter().rev().take(20).rev().map(gen_record_json).collect::<Vec<_>>()
    })
}

fn sim_report_json(r: &adversary::SimReport) -> serde_json::Value {
    serde_json::json!({
        "generations": r.generations,
        "seed": r.seed,
        "adapt_pilot": r.adapt_pilot,
        "scenario": "22x16 SOLID walls, MAZE pillars, FEAST food, frozen-seed autopilot MLP",
        "series": r.series.iter().map(gen_record_json).collect::<Vec<_>>(),
        "control": r.control.iter().map(gen_record_json).collect::<Vec<_>>(),
        "verdict": {
            "director_improved": r.verdict.director_improved,
            "first_half_mean_reward": r.verdict.first_half_mean_reward,
            "second_half_mean_reward": r.verdict.second_half_mean_reward,
            "first_half_mean_score": r.verdict.first_half_mean_score,
            "second_half_mean_score": r.verdict.second_half_mean_score,
            "peak_score_gen": r.verdict.peak_score_gen,
            "dip_then_recover": r.verdict.dip_then_recover,
            "fear_gain_end": r.verdict.fear_gain_end,
            "control_mean": r.verdict.control_mean,
            "adversarial_mean": r.verdict.adversarial_mean,
            "survival_vs_control": r.verdict.survival_vs_control
        },
        "policy": {
            "eps": r.policy.eps,
            "generation": r.policy.generation,
            "cum_reward": r.policy.cum_reward,
            "baseline": r.policy.baseline,
            "action_counts": r.policy.action_counts
        },
        "action_stats": r.action_stats.iter().enumerate().map(|(i, s)| serde_json::json!({
            "action": adversary::ACTION_LABELS[i],
            "chosen": s.chosen,
            "placed": s.placed,
            "blocked": s.blocked,
            "crash_credits": s.crash_credits,
            "lure_credits": s.lure_credits,
            "bait_eaten": s.bait_eaten
        })).collect::<Vec<_>>()
    })
}

/// Guardrail + improvement probes for /api/selftest (issue #5 acceptance:
/// safety guardrails prevent unwinnable boards; director policy improves).
fn adversarial_selftest() -> serde_json::Value {
    // Probe 1: cells near the head are rejected, the boundary cell is not.
    let near = adversary::Board {
        worm: vec![(10, 8), (9, 8), (8, 8), (7, 8)],
        dir: 0,
        foods: vec![adversary::Food { x: 15, y: 8, bait: false }],
        rocks: vec![],
        wrap: true,
    };
    let near_ok = !adversary::can_place(&near, 11, 8)
        && !adversary::can_place(&near, 12, 9)
        && adversary::can_place(&near, 13, 8);

    // Probe 2: sealing the last gap to reachable food is rejected as
    // unwinnable even though it passes the cheap min-distance gate.
    let mut wall: Vec<(i32, i32)> = Vec::new();
    for y in 0..adversary::ROWS {
        if y != 5 {
            wall.push((8, y));
        }
    }
    let sealed = adversary::Board {
        worm: vec![(5, 5), (4, 5), (3, 5)],
        dir: 0,
        foods: vec![adversary::Food { x: 12, y: 8, bait: false }],
        rocks: wall,
        wrap: false,
    };
    let seal_ok = adversary::food_reachable(&sealed, &[])
        && adversary::can_place(&sealed, 8, 5)
        && !adversary::winnable_after(&sealed, 8, 5);

    // Probe 3: a trapped head forces PASS — no placement may proceed.
    let trapped = adversary::Board {
        worm: vec![(0, 0), (0, 1), (0, 2)],
        dir: 0,
        foods: vec![adversary::Food { x: 12, y: 8, bait: false }],
        rocks: vec![(1, 0)],
        wrap: false,
    };
    let trap_ok = !adversary::head_has_escape(&trapped)
        && !adversary::winnable_after(&trapped, 12, 12);

    // Probe 4: against a frozen autopilot the worm must score less in the
    // second half of the run as the bandit learns placements.
    let frozen = adversary::run_sim(30, 7, false);
    let improve_ok = frozen.verdict.director_improved;

    // Probe 5: with adaptation on, crashes raise the pilot's fear gain.
    // 40 generations (matching the adaptive_survival_beats_control test) so the
    // fear layer saturates and probe 6's survival ratio is meaningful.
    let adaptive = adversary::run_sim(40, 11, true);
    let adapt_ok = adaptive
        .series
        .last()
        .map_or(false, |g| g.fear_gain > 0.0 && g.fear_gain <= adversary::FEAR_MAX);

    // Probe 6: the fear layer is the autopilot's adaptation — under the
    // director's hazards the worm must outlive the same brain on the undefended
    // control board (robust adaptation signal; score recovery is bounded).
    let surv_ok = adaptive.verdict.survival_vs_control > 1.3;

    let passed = [near_ok, seal_ok, trap_ok, improve_ok, adapt_ok, surv_ok]
        .iter()
        .filter(|b| **b)
        .count();
    serde_json::json!({
        "passed": passed,
        "total": 6,
        "details": {
            "min_safe_distance": near_ok,
            "unwinnable_seal_rejected": seal_ok,
            "trapped_head_forces_pass": trap_ok,
            "director_improves_vs_control": improve_ok,
            "pilot_fear_adapts": adapt_ok,
            "pilot_survival_beats_control": surv_ok
        },
        "frozen_probe": {
            "first_half_mean_reward": frozen.verdict.first_half_mean_reward,
            "second_half_mean_reward": frozen.verdict.second_half_mean_reward,
            "first_half_mean_score": frozen.verdict.first_half_mean_score,
            "second_half_mean_score": frozen.verdict.second_half_mean_score,
            "control_mean": frozen.verdict.control_mean,
            "adversarial_mean": frozen.verdict.adversarial_mean
        },
        "adaptive_probe": {
            "survival_vs_control": adaptive.verdict.survival_vs_control,
            "fear_gain_end": adaptive.verdict.fear_gain_end
        }
    })
}

async fn read_body(req: Request) -> anyhow::Result<Vec<u8>> {
    let collected = req.into_body().collect().await?;
    Ok(collected.to_bytes().to_vec())
}

fn parse_sensors(v: &serde_json::Value) -> anyhow::Result<[f32; 8]> {
    let arr = v.get("sensors").and_then(|s| s.as_array()).ok_or_else(|| anyhow::anyhow!("missing sensors array"))?;
    if arr.len() != 8 { anyhow::bail!("sensors must have 8 entries, got {}", arr.len()); }
    let mut out = [0.0f32; 8];
    for (i, item) in arr.iter().enumerate() {
        out[i] = item.as_f64().ok_or_else(|| anyhow::anyhow!("sensor {} not a number", i))? as f32;
    }
    Ok(out)
}

fn with_banner(page: &str) -> String {
    let banner = r#"<div style="position:fixed;bottom:8px;right:8px;background:#0f172a;color:#22d3ee;border:1px solid #22d3ee;border-radius:8px;padding:4px 10px;font:12px ui-monospace,monospace;z-index:99"><a style="color:#4ade80" href="/api">server brains API</a></div>"#;
    page.replacen("</body>", &format!("{}</body>", banner), 1)
}

fn resp(status: u16, ctype: &str, body: String) -> Response<String> {
    Response::builder()
        .status(status)
        .header("content-type", ctype)
        .header("access-control-allow-origin", "*")
        .body(body)
        .unwrap()
}

fn html(body: &str) -> Response<String> { resp(200, "text/html; charset=utf-8", body.to_string()) }

fn json(status: u16, value: serde_json::Value) -> Response<String> {
    resp(status, "application/json", serde_json::to_string(&value).unwrap())
}

// silence unused warnings for helpers kept for parity with the template shape
#[allow(dead_code)]
fn _unused(_: StatusCode) {}
