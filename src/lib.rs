//! Worm Lab brains as a Spin HTTP component.
//! The two trained MLPs (autopilot + environment director) behind a JSON API,
//! plus the original game UI, a batch compare endpoint, a self-test, request
//! stats, a rolling prompt board, and the worm#9 A/B canary: versioned
//! autopilot brains with a configurable traffic split, a deterministic
//! server-side arena, and per-version Prometheus metrics.
use http_body_util::BodyExt;
use spin_sdk::http::{IntoResponse, Request, Response, StatusCode};
use spin_sdk::http_service;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

mod arena;
mod brains;
mod metrics;
mod versions;
mod weights;
mod weights_challenger;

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
    pub static HTML: AtomicUsize = AtomicUsize::new(0);
    pub static ARENA: AtomicUsize = AtomicUsize::new(0);
    pub static CONFIG: AtomicUsize = AtomicUsize::new(0);
    pub static METRICS: AtomicUsize = AtomicUsize::new(0);
    pub static OTHER: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(c: &AtomicUsize) { c.fetch_add(1, Ordering::Relaxed); }
}
static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Monotonic request sequence for the un-hinted /api/step traffic split.
static STEP_SEQ: AtomicU64 = AtomicU64::new(0);
/// Monotonic sequence used to derive default arena batch seeds.
static ARENA_SEQ: AtomicU64 = AtomicU64::new(0);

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
        ("GET", "/metrics") => {
            stats::bump(&stats::METRICS);
            let (share, source) = versions::effective_share().await;
            Ok(resp(
                200,
                "text/plain; version=0.0.4; charset=utf-8",
                metrics::render(share, share_source_str(&source)),
            ))
        }
        ("GET", "/api/meta") => {
            stats::bump(&stats::META);
            let (share, source) = versions::effective_share().await;
            Ok(json(200, serde_json::json!({
                "app": "worm-lab-spin",
                "kind": "spin http component (wasm32-wasip2)",
                "brains": {
                    "autopilot": {"in": 8, "hidden": 12, "out": 3, "actions": ["straight", "left", "right"],
                        "versions": versions::NAMES.iter().enumerate().map(|(i, name)| serde_json::json!({
                            "name": name,
                            "description": versions::DESCRIPTIONS[i],
                            "weights": if i == 0 { "src/weights.rs" } else { "src/weights_challenger.rs" }
                        })).collect::<Vec<_>>()},
                    "director": {"in": 128, "hidden": 16, "logits": 14,
                        "heads": HEADS.iter().map(|(n, v)| serde_json::json!({"head": n, "values": v})).collect::<Vec<_>>(),
                        "note": "champion-only: the director classifies text, it does not play the game"}
                },
                "canary": {"challenger_share": share, "share_source": share_source_str(&source),
                    "split": "un-hinted /api/step and /api/arena traffic is split by a deterministic sequence; brain_version hints bypass the split"},
                "endpoints": [
                    "GET /            game UI (wasm runs in your browser)",
                    "GET /healthz     liveness",
                    "GET /api         this page",
                    "GET /metrics     Prometheus exposition (per-brain-version counters)",
                    "GET /api/meta    model card",
                    "POST /api/step   {sensors:[8], brain_version?} -> {action,label,probs,brain_version}",
                    "POST /api/director {text} -> {speed,theme,walls,obstacles,food}",
                    "POST /api/director/compare {texts:[..]} -> [patches]",
                    "POST /api/arena  {games?,seed?,brain_version?,challenger_share?} -> simulated games + per-version stats",
                    "GET /api/arena   cumulative per-version arena stats (since pod start)",
                    "GET /api/config  {challenger_share, share_source}",
                    "POST /api/config {challenger_share: 0..=100} -> set runtime traffic split (null clears)",
                    "GET /api/selftest  curated-prompt + sensor parity + arena + split checks",
                    "GET /api/stats   in-component request counters",
                    "POST /api/prompt  {text} -> append to prompt board",
                    "GET /api/prompt   last 10 prompt-board entries"
                ],
                "provenance": "champion weights ported from build_worm_wasm.py (seeds 7 and 123); challenger weights distilled by scripts/train_challenger.py"
            })))
        }
        ("POST", "/api/step") => {
            stats::bump(&stats::STEP);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let sensors = parse_sensors(&v)?;
            let (name, hinted) = match resolve_step_version(&v).await {
                Ok(pair) => pair,
                Err(e) => return Ok(bad_request(&e.to_string())),
            };
            let (action, probs) = brains::step_version(name, &sensors);
            metrics::record_step(name);
            let label = ["straight", "left", "right"][action];
            Ok(json(200, serde_json::json!({
                "action": action, "label": label, "probs": probs,
                "brain_version": name, "hinted": hinted
            })))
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
        ("POST", "/api/arena") => {
            stats::bump(&stats::ARENA);
            let body = read_body(req).await?;
            let v: serde_json::Value = if body.is_empty() {
                serde_json::json!({})
            } else {
                serde_json::from_slice(&body)?
            };
            // Explicit brain_version: evaluate exactly one game of that version.
            if let Some(hint) = v.get("brain_version").and_then(|b| b.as_str()) {
                let name = match canonical_version(hint) {
                    Ok(n) => n,
                    Err(e) => return Ok(bad_request(&e.to_string())),
                };
                let seed = v.get("seed").and_then(|s| s.as_u64())
                    .unwrap_or_else(|| ARENA_SEQ.fetch_add(1, Ordering::Relaxed));
                let g = arena::run_game(name, seed);
                metrics::record_game(name, u64::from(g.ticks), u64::from(g.apples), u64::from(g.score), g.died);
                return Ok(json(200, serde_json::json!({
                    "mode": "single",
                    "brain_version": name,
                    "game": game_json(&g)
                })));
            }
            let games = v.get("games").and_then(|g| g.as_u64()).unwrap_or(20).clamp(1, 100) as u32;
            let share = match parse_share_field(v.get("challenger_share")) {
                Ok(Some(s)) => s,
                Ok(None) => versions::effective_share().await.0,
                Err(e) => return Ok(bad_request(&e.to_string())),
            };
            let base_seed = v.get("seed").and_then(|s| s.as_u64())
                .unwrap_or_else(|| ARENA_SEQ.fetch_add(1, Ordering::Relaxed));
            let report = arena::run_batch(games, share, base_seed);
            for g in &report.results {
                metrics::record_game(g.brain_version, u64::from(g.ticks), u64::from(g.apples), u64::from(g.score), g.died);
            }
            Ok(json(200, batch_json(&report)))
        }
        ("GET", "/api/arena") => {
            stats::bump(&stats::ARENA);
            let (share, source) = versions::effective_share().await;
            let snap = metrics::stats_snapshot();
            let mut version_stats = serde_json::Map::new();
            for (i, name) in versions::NAMES.iter().enumerate() {
                version_stats.insert(name.to_string(), stats_json(&snap[i]));
            }
            Ok(json(200, serde_json::json!({
                "note": "cumulative arena stats since pod start; POST /api/arena to run a batch",
                "challenger_share": share,
                "share_source": share_source_str(&source),
                "versions": version_stats
            })))
        }
        ("GET", "/api/config") => {
            stats::bump(&stats::CONFIG);
            let (share, source) = versions::effective_share().await;
            Ok(json(200, serde_json::json!({
                "challenger_share": share,
                "share_source": share_source_str(&source),
                "override_set": versions::share_override().is_some(),
                "versions": versions::NAMES,
                "note": "POST {\"challenger_share\": N} sets a runtime override (0..=100, null clears); overrides reset to the manifest default on pod restart"
            })))
        }
        ("POST", "/api/config") => {
            stats::bump(&stats::CONFIG);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            match v.get("challenger_share") {
                None => {
                    return Ok(bad_request(
                        "missing challenger_share (integer 0..=100, or null to clear the override)",
                    ))
                }
                Some(serde_json::Value::Null) => {
                    versions::set_share_override(None);
                    let (share, source) = versions::effective_share().await;
                    return Ok(json(200, serde_json::json!({
                        "updated": true, "cleared": true,
                        "challenger_share": share, "share_source": share_source_str(&source)
                    })));
                }
                Some(s) => {
                    let n = match s.as_u64() {
                        Some(n) => n,
                        None => {
                            return Ok(bad_request(
                                "challenger_share must be an integer 0..=100, or null to clear",
                            ))
                        }
                    };
                    if !versions::valid_share(n) {
                        return Ok(bad_request(&format!(
                            "challenger_share must be 0..=100, got {n}"
                        )));
                    }
                    versions::set_share_override(Some(n as u8));
                }
            }
            let (share, source) = versions::effective_share().await;
            Ok(json(200, serde_json::json!({
                "updated": true,
                "challenger_share": share,
                "share_source": share_source_str(&source),
                "note": "runtime override; resets to the manifest default on pod restart"
            })))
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
            let mut cdetails = Vec::new();
            for (s, want) in SELFTEST_SENSORS {
                let (got, _) = brains::step(&s);
                let ok = got == want;
                sensors_ok += ok as usize;
                let (got_c, probs_c) = brains::step_version(versions::CHALLENGER, &s);
                cdetails.push(serde_json::json!({
                    "sensors": s, "champion": got, "challenger": got_c,
                    "challenger_probs_sum": (probs_c[0] + probs_c[1] + probs_c[2]) as f64, "ok": ok
                }));
                sdetails.push(serde_json::json!({"sensors": s, "want": want, "got": got, "ok": ok}));
            }
            // Arena smoke: a small split batch must account for every game.
            let smoke = arena::run_batch(6, 50, 4242);
            let arena_ok = smoke.results.len() == 6
                && smoke.results.iter().all(|g| g.died || g.timed_out)
                && smoke.results.iter().map(|g| u64::from(g.score)).sum::<u64>()
                    == smoke.stats.iter().map(|s| s.score).sum::<u64>();
            // Split accounting: extremes route every game to one version.
            let all_champ = arena::run_batch(20, 0, 7);
            let all_chall = arena::run_batch(20, 100, 7);
            let split_ok = all_champ.for_version(versions::CHALLENGER).games == 0
                && all_chall.for_version(versions::CHAMPION).games == 0;
            let (share, source) = versions::effective_share().await;
            Ok(json(200, serde_json::json!({
                "prompts": {"passed": prompts_ok, "total": CURATED.len()},
                "sensors": {"passed": sensors_ok, "total": SELFTEST_SENSORS.len()},
                "prompt_details": details,
                "sensor_details": sdetails,
                "challenger_details": cdetails,
                "arena_smoke": {"passed": arena_ok, "games": smoke.results.len()},
                "split_accounting": {"passed": split_ok},
                "config": {"challenger_share": share, "share_source": share_source_str(&source)}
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
                "prompt_save": stats::PROMPT_SAVE.load(Ordering::Relaxed),
                "prompt_get": stats::PROMPT_GET.load(Ordering::Relaxed),
                "meta": stats::META.load(Ordering::Relaxed),
                "selftest": stats::SELFTEST.load(Ordering::Relaxed),
                "stats": stats::STATS.load(Ordering::Relaxed),
                "arena": stats::ARENA.load(Ordering::Relaxed),
                "config": stats::CONFIG.load(Ordering::Relaxed),
                "metrics": stats::METRICS.load(Ordering::Relaxed),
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
<li><code>curl -X POST HOST/api/step -d '{"sensors":[1,0,0,1,0,0,0,0]}'</code> &middot; add <code>"brain_version":"challenger"</code> to pin a brain</li>
<li><code>curl -X POST HOST/api/director/compare -d '{"texts":["slow zen garden","turbo cyberpunk feast"]}'</code></li>
<li><code>curl HOST/api/selftest</code> &middot; <code>curl HOST/api/meta</code> &middot; <code>curl HOST/api/stats</code></li>
<li><code>curl -X POST HOST/api/prompt -d '{"text":"matrix hacker terminal with food frenzy"}'</code> then <code>curl HOST/api/prompt</code></li>
</ul>
<h1>A/B canary (worm#9)</h1>
<ul>
<li><code>curl HOST/metrics</code> &middot; Prometheus counters per <code>brain_version</code></li>
<li><code>curl -X POST HOST/api/arena -d '{"games":20}'</code> &middot; simulated games, split by the live config</li>
<li><code>curl -X POST HOST/api/arena -d '{"brain_version":"challenger","seed":7}'</code> &middot; one reproducible game</li>
<li><code>curl HOST/api/config</code> &middot; <code>curl -X POST HOST/api/config -d '{"challenger_share":50}'</code> &middot; traffic split</li>
<li><code>curl HOST/api/arena</code> &middot; cumulative per-version stats</li>
</ul>
<p><a href="/">back to the game</a></p>
"#;

fn share_source_str(source: &versions::ShareSource) -> &'static str {
    match source {
        versions::ShareSource::Override => "override",
        versions::ShareSource::ManifestVariables => "manifest-variables",
        versions::ShareSource::CodeDefault => "code-default",
    }
}

/// Canonical &'static str for a user-supplied brain version name, or 400.
fn canonical_version(hint: &str) -> anyhow::Result<&'static str> {
    if versions::is_known(hint) {
        return Ok(if hint == versions::CHALLENGER {
            versions::CHALLENGER
        } else {
            versions::CHAMPION
        });
    }
    anyhow::bail!(
        "unknown brain_version '{}'; known versions: {}",
        hint,
        versions::NAMES.join(", ")
    )
}

/// Parse an optional `challenger_share` JSON field: absent/null -> None (fall
/// back to the effective config); integer 0..=100 -> Some; anything else -> Err.
fn parse_share_field(field: Option<&serde_json::Value>) -> anyhow::Result<Option<u8>> {
    match field {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(s) => {
            let n = s
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("challenger_share must be an integer 0..=100"))?;
            if !versions::valid_share(n) {
                anyhow::bail!("challenger_share must be 0..=100, got {n}");
            }
            Ok(Some(n as u8))
        }
    }
}

/// 400 response with a JSON error message (input validation failures).
fn bad_request(msg: &str) -> Response<String> {
    json(400, serde_json::json!({"error": msg}))
}

/// Resolve the brain version for /api/step: an explicit `brain_version` hint
/// pins the version; otherwise the configured traffic split decides from the
/// monotonic request sequence.
async fn resolve_step_version(v: &serde_json::Value) -> anyhow::Result<(&'static str, bool)> {
    if let Some(hint) = v.get("brain_version").and_then(|b| b.as_str()) {
        return Ok((canonical_version(hint)?, true));
    }
    let seq = STEP_SEQ.fetch_add(1, Ordering::Relaxed);
    let (share, _) = versions::effective_share().await;
    Ok((versions::split_version(seq, share), false))
}

fn game_json(g: &arena::GameResult) -> serde_json::Value {
    serde_json::json!({
        "brain_version": g.brain_version,
        "seed": g.seed,
        "ticks": g.ticks,
        "apples": g.apples,
        "score": g.score,
        "died": g.died,
        "timed_out": g.timed_out
    })
}

fn stats_json(s: &arena::VersionStats) -> serde_json::Value {
    serde_json::json!({
        "games": s.games,
        "ticks": s.ticks,
        "apples": s.apples,
        "deaths": s.deaths,
        "score": s.score,
        "avg_survival_ticks": s.avg_survival_ticks(),
        "avg_score": s.avg_score(),
        "apples_per_game": s.apples_per_game()
    })
}

fn batch_json(report: &arena::BatchReport) -> serde_json::Value {
    let mut versions = serde_json::Map::new();
    for (i, name) in versions::NAMES.iter().enumerate() {
        versions.insert(name.to_string(), stats_json(&report.stats[i]));
    }
    serde_json::json!({
        "mode": "batch",
        "challenger_share": report.challenger_share,
        "base_seed": report.base_seed,
        "games": report.games_requested,
        "versions": versions,
        "results": report.results.iter().map(game_json).collect::<Vec<_>>()
    })
}

fn director_patch(text: &str) -> serde_json::Value {
    let idx = brains::director(text);
    let mut patch = serde_json::Map::new();
    for (i, (name, values)) in HEADS.iter().enumerate() {
        patch.insert(name.to_string(), serde_json::json!(values[idx[i]]));
    }
    serde_json::Value::Object(patch)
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