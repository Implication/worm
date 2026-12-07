//! Worm Lab brains as a Spin HTTP component.
//! The two trained MLPs (autopilot + environment director) behind a JSON API,
//! plus the original game UI, a batch compare endpoint, a self-test, request
//! stats, and a rolling prompt board.
use http_body_util::BodyExt;
use spin_sdk::http::{IntoResponse, Request, Response, StatusCode};
use spin_sdk::http_service;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

mod brains;
mod presets;
mod race;
mod weights;
mod warp;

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
    pub static PRESETS: AtomicUsize = AtomicUsize::new(0);
    pub static RACE: AtomicUsize = AtomicUsize::new(0);
    pub static HTML: AtomicUsize = AtomicUsize::new(0);
    pub static OTHER: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(c: &AtomicUsize) { c.fetch_add(1, Ordering::Relaxed); }
}
static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Runtime preset overrides (POST /api/presets) — editable without a rebuild,
/// merged over the shipped `presets/personalities.json` data.
static OVERRIDES: Mutex<Vec<presets::Preset>> = Mutex::new(Vec::new());

fn merged_presets() -> anyhow::Result<Vec<presets::Preset>> {
    let file = presets::load()?;
    let mut out = file.presets;
    let overrides = OVERRIDES.lock().unwrap();
    for o in overrides.iter() {
        match out.iter_mut().find(|p| p.name == o.name) {
            Some(slot) => *slot = o.clone(),
            None => out.push(o.clone()),
        }
    }
    Ok(out)
}

fn find_preset(all: &[presets::Preset], name: &str) -> anyhow::Result<presets::Preset> {
    all.iter()
        .find(|p| p.name == name)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("unknown preset {name:?}; available: {}", preset_names(all)))
}

fn preset_by_name(name: &str) -> anyhow::Result<presets::Preset> {
    find_preset(&merged_presets()?, name)
}

fn preset_names(all: &[presets::Preset]) -> String {
    all.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ")
}

/// Parse + validate the optional race world. Defaults are the standard
/// gauntlet: solid walls, maze obstacles, feast food, normal speed.
/// Only simulation-relevant keys are accepted (theme is cosmetic, lives in
/// the live UI / preset worlds).
fn parse_race_world(v: Option<&serde_json::Value>) -> anyhow::Result<(race::Board, serde_json::Value)> {
    let obj = match v {
        None => serde_json::json!({}),
        Some(x) => x.clone(),
    };
    let map = obj.as_object().ok_or_else(|| anyhow::anyhow!("world must be an object"))?;
    for k in map.keys() {
        if !["walls", "obstacles", "food", "speed"].contains(&k.as_str()) {
            anyhow::bail!("unknown world key {k:?}; race world accepts walls, obstacles, food, speed");
        }
    }
    let pick = |key: &str, allowed: &[&str], default: &str| -> anyhow::Result<String> {
        match map.get(key) {
            None => Ok(default.to_string()),
            Some(val) => {
                let s = val.as_str().ok_or_else(|| anyhow::anyhow!("world.{key} must be a string"))?;
                if !allowed.contains(&s) {
                    anyhow::bail!("world.{key} = {s:?} not in {allowed:?}");
                }
                Ok(s.to_string())
            }
        }
    };
    let walls = pick("walls", &weights::WALLS[..], weights::WALLS[0])?;
    let obstacles = pick("obstacles", &weights::OBSTACLES[..], weights::OBSTACLES[1])?;
    let food = pick("food", &weights::FOODS[..], weights::FOODS[1])?;
    let speed = pick("speed", &weights::SPEEDS[..], weights::SPEEDS[1])?;
    let board = race::Board {
        walls: match walls.as_str() { "WRAP" => race::Walls::Wrap, _ => race::Walls::Solid },
        obstacles: match obstacles.as_str() { "CLEAR" => race::Obstacles::Clear, _ => race::Obstacles::Maze },
        food: match food.as_str() { "SINGLE" => race::Food::Single, "FRENZY" => race::Food::Frenzy, _ => race::Food::Feast },
        turbo: speed == "TURBO",
    };
    Ok((board, serde_json::json!({"walls": walls, "obstacles": obstacles, "food": food, "speed": speed})))
}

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
            let preset_names = merged_presets().map(|all| preset_names(&all)).unwrap_or_else(|e| format!("error: {e}"));
            Ok(json(200, serde_json::json!({
                "app": "worm-lab-spin",
                "kind": "spin http component (wasm32-wasip2)",
                "brains": {
                    "autopilot": {"in": 8, "hidden": 12, "out": 3, "actions": ["straight", "left", "right"]},
                    "director": {"in": 128, "hidden": 16, "logits": 14,
                        "heads": HEADS.iter().map(|(n, v)| serde_json::json!({"head": n, "values": v})).collect::<Vec<_>>()}
                },
                "presets": {
                    "source": "presets/personalities.json",
                    "names": preset_names,
                    "schema": "warp {fear, hunger, bias{straight,left,right}} + world {speed,theme,walls,obstacles,food}",
                    "editable": "JSON data, no code forks; runtime overrides via POST /api/presets"
                },
                "endpoints": [
                    "GET /            game UI (wasm runs in your browser)",
                    "GET /healthz     liveness",
                    "GET /api         this page",
                    "GET /api/meta    model card",
                    "POST /api/step   {sensors:[8], preset?} -> {action,label,probs,preset}",
                    "POST /api/director {text} -> {speed,theme,walls,obstacles,food}",
                    "POST /api/director/compare {texts:[..]} -> [patches]",
                    "GET /api/presets   personality preset data (reward warp + world)",
                    "GET /api/presets/<name>   one preset",
                    "POST /api/presets {preset} -> runtime override (no rebuild)",
                    "DELETE /api/presets/<name>   drop a runtime override",
                    "POST /api/race   {presets?,ticks?,seed?,world?} -> survival comparison",
                    "GET /api/selftest  curated-prompt + sensor + warp parity check",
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
            let preset_name = v.get("preset").and_then(|p| p.as_str());
            let (action, probs) = match preset_name {
                // Personality preset: sensors -> warp -> the one pilot MLP -> bias.
                Some(name) => {
                    let preset = preset_by_name(name)?;
                    let d = warp::decide(&sensors, &preset.warp);
                    (d.action, d.probs)
                }
                None => brains::step(&sensors),
            };
            let label = ["straight", "left", "right"][action];
            Ok(json(200, serde_json::json!({"action": action, "label": label, "probs": probs, "preset": preset_name})))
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
        ("GET", "/api/presets") => {
            stats::bump(&stats::PRESETS);
            let all = merged_presets()?;
            Ok(json(200, serde_json::json!({
                "source": "presets/personalities.json (+ runtime overrides)",
                "count": all.len(),
                "overrides": OVERRIDES.lock().unwrap().len(),
                "presets": all
            })))
        }
        ("GET", p) if p.starts_with("/api/presets/") => {
            stats::bump(&stats::PRESETS);
            let name = &p["/api/presets/".len()..];
            match preset_by_name(name) {
                Ok(preset) => Ok(json(200, serde_json::to_value(preset)?)),
                Err(e) => Ok(json(404, serde_json::json!({"error": e.to_string()}))),
            }
        }
        ("POST", "/api/presets") => {
            stats::bump(&stats::PRESETS);
            let body = read_body(req).await?;
            let preset: presets::Preset = serde_json::from_slice(&body)?;
            presets::validate_preset(&preset)?;
            let mut overrides = OVERRIDES.lock().unwrap();
            match overrides.iter_mut().find(|p| p.name == preset.name) {
                Some(slot) => *slot = preset.clone(),
                None => overrides.push(preset.clone()),
            }
            let n = overrides.len();
            drop(overrides);
            Ok(json(201, serde_json::json!({
                "saved": true,
                "name": preset.name,
                "overrides": n,
                "note": "runtime override, live until the pod restarts; commit presets/personalities.json to ship it"
            })))
        }
        ("DELETE", p) if p.starts_with("/api/presets/") => {
            stats::bump(&stats::PRESETS);
            let name = &p["/api/presets/".len()..];
            let mut overrides = OVERRIDES.lock().unwrap();
            let before = overrides.len();
            overrides.retain(|o| o.name != name);
            let removed = overrides.len() < before;
            Ok(json(200, serde_json::json!({
                "removed": removed,
                "name": name,
                "note": "drops a runtime override; shipped presets always remain"
            })))
        }
        ("POST", "/api/race") => {
            stats::bump(&stats::RACE);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let all = merged_presets()?;
            let chosen: Vec<presets::Preset> = match v.get("presets").and_then(|x| x.as_array()) {
                Some(names) => {
                    if names.len() > 8 { anyhow::bail!("race accepts at most 8 presets"); }
                    let mut out = Vec::new();
                    for n in names {
                        let name = n.as_str().ok_or_else(|| anyhow::anyhow!("preset names must be strings"))?;
                        out.push(find_preset(&all, name)?);
                    }
                    if out.is_empty() { anyhow::bail!("race needs at least one preset"); }
                    out
                }
                None => all,
            };
            let ticks = v.get("ticks").and_then(|t| t.as_u64()).unwrap_or(1000);
            if !(1..=20_000).contains(&ticks) { anyhow::bail!("ticks must be in 1..=20000, got {ticks}"); }
            let seed = v.get("seed").and_then(|s| s.as_u64()).unwrap_or(42);
            let (board, world_json) = parse_race_world(v.get("world"))?;
            let results = race::race(&chosen, board, ticks as u32, seed);
            let ranking = race::rank(&results);
            Ok(json(200, serde_json::json!({
                "seed": seed,
                "ticks": ticks,
                "world": world_json,
                "results": results,
                "ranking": ranking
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
            for (s, want) in SELFTEST_SENSORS {
                let (got, _) = brains::step(&s);
                let ok = got == want;
                sensors_ok += ok as usize;
                sdetails.push(serde_json::json!({"sensors": s, "want": want, "got": got, "ok": ok}));
            }
            // Warp parity: a neutral warp must reproduce the raw pilot exactly
            // (the preset path is the same code path, not a fork).
            let mut warp_ok = 0usize;
            let mut wdetails = Vec::new();
            for (s, _) in SELFTEST_SENSORS {
                let raw = brains::step(&s);
                let d = warp::decide(&s, &warp::Warp::default());
                let ok = raw.0 == d.action && (0..3).all(|k| (raw.1[k] - d.probs[k]).abs() < 1e-6);
                warp_ok += ok as usize;
                wdetails.push(serde_json::json!({"sensors": s, "action": d.action, "ok": ok}));
            }
            // Preset data + race engine: shipped data loads, and the race is
            // deterministic (same seed => identical outcomes).
            let merged = merged_presets();
            let names = merged.as_ref().map(|all| preset_names(all)).unwrap_or_else(|e| format!("error: {e}"));
            let count = merged.as_ref().map(|all| all.len()).unwrap_or(0);
            let race_sample = match &merged {
                Ok(all) if !all.is_empty() => {
                    let board = race::Board {
                        walls: race::Walls::Solid,
                        obstacles: race::Obstacles::Maze,
                        food: race::Food::Feast,
                        turbo: false,
                    };
                    let a = race::race(all, board, 400, 7);
                    let b = race::race(all, board, 400, 7);
                    Some(serde_json::json!({"deterministic": a == b, "results": a}))
                }
                _ => None,
            };
            Ok(json(200, serde_json::json!({
                "prompts": {"passed": prompts_ok, "total": CURATED.len()},
                "sensors": {"passed": sensors_ok, "total": SELFTEST_SENSORS.len()},
                "warp": {"passed": warp_ok, "total": SELFTEST_SENSORS.len(), "details": wdetails},
                "presets": {"count": count, "names": names},
                "race": race_sample,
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
                "prompt_save": stats::PROMPT_SAVE.load(Ordering::Relaxed),
                "prompt_get": stats::PROMPT_GET.load(Ordering::Relaxed),
                "meta": stats::META.load(Ordering::Relaxed),
                "selftest": stats::SELFTEST.load(Ordering::Relaxed),
                "stats": stats::STATS.load(Ordering::Relaxed),
                "presets": stats::PRESETS.load(Ordering::Relaxed),
                "race": stats::RACE.load(Ordering::Relaxed),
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
<li><code>curl -X POST HOST/api/step -d '{"sensors":[1,0,0,1,0,0,0,0],"preset":"greedy"}'</code> &middot; personalities: <code>GET HOST/api/presets</code></li>
<li><code>curl -X POST HOST/api/race -d '{"ticks":1500,"seed":42,"world":{"walls":"SOLID","obstacles":"MAZE","food":"FEAST","speed":"NORMAL"}}'</code> &middot; survival comparison of all brains on one board</li>
<li><code>curl -X POST HOST/api/presets -d @my-preset.json</code> &middot; runtime preset override (no rebuild) &middot; <code>curl -X DELETE HOST/api/presets/my-preset</code></li>
<li><code>curl -X POST HOST/api/director/compare -d '{"texts":["slow zen garden","turbo cyberpunk feast"]}'</code></li>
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
