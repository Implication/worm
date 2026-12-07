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
mod cues;
mod weights;
mod weights_v2;

const UI: &str = include_str!("../ui/index.html");
const HEADS: [(&str, &[&str]); 5] = [
    ("speed", &["SLOW", "NORMAL", "TURBO"]),
    ("theme", &["CYBER", "MATRIX", "GARDEN", "VOLCANO"]),
    ("walls", &["SOLID", "WRAP"]),
    ("obstacles", &["CLEAR", "MAZE", "PATROL"]),
    ("food", &["SINGLE", "FEAST", "FRENZY"]),
];
/// The v2 sensor contract (issue #6). Dims 0..8 are the legacy v1 contract.
const SENSOR_NAMES: [&str; 15] = [
    "danger_straight",
    "danger_left",
    "danger_right",
    "food_forward",
    "food_left",
    "food_right",
    "food_behind",
    "turbo",
    "rain_intensity",
    "fog_density",
    "sight_range_fraction",
    "puddle_straight_ahead",
    "puddle_side_ahead",
    "block_in_ahead_cells",
    "block_within_2",
];
/// Curated prompts + expected head indices, straight from the build script.
const CURATED: [(&str, [usize; 5]); 8] = [
    (
        "cyberpunk neon turbo with a feast of apples and wrap walls",
        [2, 0, 1, 0, 1],
    ),
    (
        "slow peaceful garden with rock obstacles and single apple",
        [0, 2, 0, 1, 0],
    ),
    (
        "volcano lava maze with solid walls and turbo speed",
        [2, 3, 0, 1, 0],
    ),
    (
        "matrix hacker terminal with food frenzy and portal wrap edges",
        [1, 1, 1, 0, 2],
    ),
    (
        "make it super fast neon arcade with tons of apples and no walls",
        [2, 0, 1, 0, 2],
    ),
    (
        "calm zen nature forest with open flat board and one apple",
        [0, 2, 1, 0, 0],
    ),
    (
        "fire inferno dungeon with barriers and rapid overdrive",
        [2, 3, 0, 1, 1],
    ),
    (
        "retro green code mode steady speed classic",
        [1, 1, 0, 0, 0],
    ),
];
const SELFTEST_SENSORS: [([f32; 8], usize); 3] = [
    ([1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0], 1),
    ([0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0], 2),
    ([1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0], 0),
];
/// (text, expected weather cue, expected patrol cue) parity vectors for the
/// deterministic cue layer (issue #6). Mirrors the unit tests in cues.rs.
const CUE_SELFTEST: [(&str, Option<&str>, bool); 6] = [
    ("stormy night with patrolling walls", Some("STORM"), true),
    ("foggy morning, slow zen pace", Some("FOG"), false),
    ("hacker terminal with green code rain", None, false),
    ("no hazards, clear skies", Some("CLEAR"), false),
    ("heavy drizzle and puddles", Some("RAIN"), false),
    ("moving walls close in", None, true),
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
    pub static OTHER: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(c: &AtomicUsize) {
        c.fetch_add(1, Ordering::Relaxed);
    }
}
static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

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
        ("GET", "/healthz") => Ok(json(
            200,
            serde_json::json!({"status": "ok", "app": "worm-lab-spin"}),
        )),
        ("GET", "/api") => {
            stats::bump(&stats::HTML);
            Ok(html(API_PAGE))
        }
        ("GET", "/api/meta") => {
            stats::bump(&stats::META);
            Ok(json(
                200,
                serde_json::json!({
                    "app": "worm-lab-spin",
                    "kind": "spin http component (wasm32-wasip2)",
                    "sensor_version": 2,
                    "brains": {
                        "autopilot": {"in": 15, "hidden": 12, "out": 3, "actions": ["straight", "left", "right"],
                            "legacy_v1": {"in": 8, "note": "/api/step still accepts 8-dim v1 vectors (frozen weights)"}},
                        "director": {"in": 128, "hidden": 16, "logits": 14,
                            "heads": HEADS.iter().map(|(n, v)| serde_json::json!({"head": n, "values": v})).collect::<Vec<_>>()},
                        // weather is not a neural head: values come from the
                        // deterministic cue layer (src/cues.rs, mirrors WORLD_CUES in the UI)
                        "weather_head": {"head": "weather", "values": cues::WEATHERS,
                            "source": "deterministic cue overlay (src/cues.rs), not a neural head"}
                    },
                    "sensor_contract": {
                        "version": 2,
                        "dims": 15,
                        "names": SENSOR_NAMES,
                        "notes": [
                            "dims 0..8 are the legacy v1 contract and keep their meaning",
                            "rain_intensity: CLEAR 0.0, RAIN 0.7, STORM 1.0",
                            "fog_density: FOG 0.7, STORM 0.5, else 0.0",
                            "sight_range_fraction: max(3, 8 - round(4*fog)) / 8 (fog shrinks food sensing)",
                            "food dims 3..7 are fog-gated: blind => all four 0",
                            "puddle dims: 1.0 when the ahead cell(s) are puddles (rain slows the worm there)",
                            "block dims: 1.0 when patrolling blocks occupy an ahead cell / are within manhattan distance 2"
                        ]
                    },
                    "endpoints": [
                        "GET /            game UI (wasm director runs in your browser)",
                        "GET /healthz     liveness",
                        "GET /api         this page",
                        "GET /api/meta    model card",
                        "POST /api/step   {sensors:[8|15]} -> {action,label,probs,sensor_version}",
                        "POST /api/director {text} -> {speed,theme,walls,obstacles,food[,weather]}",
                        "POST /api/director/compare {texts:[..]} -> [patches]",
                        "GET /api/selftest  curated-prompt + v1/v2 sensor parity + cue checks",
                        "GET /api/stats   in-component request counters",
                        "POST /api/prompt  {text} -> append to prompt board",
                        "GET /api/prompt   last 10 prompt-board entries"
                    ],
                    "provenance": "v1 weights ported from build_worm_wasm.py (seeds 7 and 123); v2 autopilot distilled from an oracle policy by train/build_worm_brains.py (see train/baselines.md)"
                }),
            ))
        }
        ("POST", "/api/step") => {
            stats::bump(&stats::STEP);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let (action, probs, sensor_version) = match parse_sensors(&v)? {
                SensorVec::V1(s) => {
                    let (a, p) = brains::step(&s);
                    (a, p, 1)
                }
                SensorVec::V2(s) => {
                    let (a, p) = brains::step_v2(&s);
                    (a, p, 2)
                }
            };
            let label = ["straight", "left", "right"][action];
            Ok(json(
                200,
                serde_json::json!({"action": action, "label": label, "probs": probs, "sensor_version": sensor_version}),
            ))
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
            let texts = v
                .get("texts")
                .and_then(|t| t.as_array())
                .ok_or_else(|| anyhow::anyhow!("missing texts array"))?;
            if texts.len() > 8 {
                anyhow::bail!("compare accepts at most 8 texts");
            }
            let mut out = Vec::new();
            for t in texts {
                let text = t.as_str().unwrap_or("");
                let mut p = director_patch(text);
                if let Some(obj) = p.as_object_mut() {
                    obj.insert("text".into(), serde_json::json!(text));
                }
                out.push(p);
            }
            Ok(json(200, serde_json::Value::Array(out)))
        }
        ("POST", "/api/prompt") => {
            stats::bump(&stats::PROMPT_SAVE);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let text = v
                .get("text")
                .and_then(|t| t.as_str())
                .ok_or_else(|| anyhow::anyhow!("missing text"))?;
            let mut patch = director_patch(text);
            if let Some(obj) = patch.as_object_mut() {
                obj.insert("text".into(), serde_json::json!(text));
            }
            let mut board = PROMPTS.lock().unwrap();
            board.push(serde_json::to_string(&patch)?);
            if board.len() > 10 {
                board.remove(0);
            }
            Ok(json(
                201,
                serde_json::json!({"saved": true, "board_size": board.len()}),
            ))
        }
        ("GET", "/api/prompt") => {
            stats::bump(&stats::PROMPT_GET);
            let board = PROMPTS.lock().unwrap();
            let entries: Vec<serde_json::Value> = board
                .iter()
                .filter_map(|s| serde_json::from_str(s).ok())
                .collect();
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
                sdetails.push(serde_json::json!({"version": 1, "sensors": s, "want": want, "got": got, "ok": ok}));
            }
            for (s, want) in weights_v2::V2_SELFTEST {
                let (got, _) = brains::step_v2(&s);
                let ok = got == want;
                sensors_ok += ok as usize;
                sdetails.push(serde_json::json!({"version": 2, "sensors": s, "want": want, "got": got, "ok": ok}));
            }
            let mut cues_ok = 0usize;
            let mut cdetails = Vec::new();
            for (text, want_weather, want_patrol) in CUE_SELFTEST {
                let got_weather = cues::weather_cue(text);
                let got_patrol = cues::patrol_cue(text);
                let ok = got_weather == want_weather && got_patrol == want_patrol;
                cues_ok += ok as usize;
                cdetails.push(serde_json::json!({
                    "text": text, "want_weather": want_weather, "got_weather": got_weather,
                    "want_patrol": want_patrol, "got_patrol": got_patrol, "ok": ok
                }));
            }
            Ok(json(
                200,
                serde_json::json!({
                    "prompts": {"passed": prompts_ok, "total": CURATED.len()},
                    "sensors": {"passed": sensors_ok, "total": SELFTEST_SENSORS.len() + weights_v2::V2_SELFTEST.len()},
                    "cues": {"passed": cues_ok, "total": CUE_SELFTEST.len()},
                    "prompt_details": details,
                    "sensor_details": sdetails,
                    "cue_details": cdetails
                }),
            ))
        }
        ("GET", "/api/stats") => {
            stats::bump(&stats::STATS);
            Ok(json(
                200,
                serde_json::json!({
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
                    "other": stats::OTHER.load(Ordering::Relaxed),
                    "prompt_board": PROMPTS.lock().unwrap().len()
                }),
            ))
        }
        _ => {
            stats::bump(&stats::OTHER);
            Ok(json(
                404,
                serde_json::json!({"error": "not found", "path": path}),
            ))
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
<li><code>curl -X POST HOST/api/step -d '{"sensors":[1,0,0,1,0,0,0,0]}'</code> (8-dim v1) or a 15-dim v2 vector</li>
<li><code>curl -X POST HOST/api/director -d '{"text":"stormy night with patrolling walls"}'</code></li>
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
        // the neural obstacles head only emits CLEAR/MAZE (indices 0/1);
        // PATROL is layered on by the deterministic cue below
        patch.insert(
            name.to_string(),
            serde_json::json!(values[idx[i].min(values.len() - 1)]),
        );
    }
    // weather & patrol hazards: deterministic cue overlay (issue #6), same
    // philosophy as WORLD_CUES in ui/index.html
    if let Some(weather) = cues::weather_cue(text) {
        patch.insert("weather".to_string(), serde_json::json!(weather));
    }
    if cues::patrol_cue(text) {
        patch.insert("obstacles".to_string(), serde_json::json!("PATROL"));
    }
    serde_json::Value::Object(patch)
}

async fn read_body(req: Request) -> anyhow::Result<Vec<u8>> {
    let collected = req.into_body().collect().await?;
    Ok(collected.to_bytes().to_vec())
}

/// /api/step accepts both sensor contract versions: legacy 8-dim (v1, frozen
/// weights) and the weather-aware 15-dim v2 contract (issue #6).
enum SensorVec {
    V1([f32; 8]),
    V2([f32; 15]),
}

fn parse_sensors(v: &serde_json::Value) -> anyhow::Result<SensorVec> {
    let arr = v
        .get("sensors")
        .and_then(|s| s.as_array())
        .ok_or_else(|| anyhow::anyhow!("missing sensors array"))?;
    match arr.len() {
        8 => {
            let mut out = [0.0f32; 8];
            for (i, item) in arr.iter().enumerate() {
                out[i] = item
                    .as_f64()
                    .ok_or_else(|| anyhow::anyhow!("sensor {} not a number", i))?
                    as f32;
            }
            Ok(SensorVec::V1(out))
        }
        15 => {
            let mut out = [0.0f32; 15];
            for (i, item) in arr.iter().enumerate() {
                out[i] = item
                    .as_f64()
                    .ok_or_else(|| anyhow::anyhow!("sensor {} not a number", i))?
                    as f32;
            }
            Ok(SensorVec::V2(out))
        }
        other => anyhow::bail!("sensors must have 8 (v1) or 15 (v2) entries, got {}", other),
    }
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

fn html(body: &str) -> Response<String> {
    resp(200, "text/html; charset=utf-8", body.to_string())
}

fn json(status: u16, value: serde_json::Value) -> Response<String> {
    resp(
        status,
        "application/json",
        serde_json::to_string(&value).unwrap(),
    )
}

// silence unused warnings for helpers kept for parity with the template shape
#[allow(dead_code)]
fn _unused(_: StatusCode) {}
