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
/// Warp parity cases against the shipped weights:
/// (sensors, [hunger, fear, curiosity], plain action, warped action).
/// The warped action must differ from the plain one — proof the sliders
/// steer the pilot. Regenerate if the weights ever change.
/// Sensor dims: [dangerS, dangerL, dangerR, foodAhead, foodLeft, foodRight, foodBehind, turbo]
const SELFTEST_WARPS: [([f32; 8], [f32; 3], usize, usize); 3] = [
    // glutton: apples left+behind -> turns left even with danger both sides
    ([0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 1.0, 1.0], [1.0, 0.0, 0.0], 0, 1),
    // explorer: brave past danger ahead/left toward the apple ahead
    ([1.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0], [0.0, 0.0, 1.0], 2, 0),
    // paranoid: left danger + food behind -> avoids instead of turning right
    ([0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0], [0.0, 1.0, 0.0], 2, 0),
];

mod stats {
    use std::sync::atomic::{AtomicUsize, Ordering};
    pub static TOTAL: AtomicUsize = AtomicUsize::new(0);
    pub static STEP: AtomicUsize = AtomicUsize::new(0);
    pub static DIRECTOR: AtomicUsize = AtomicUsize::new(0);
    pub static COMPARE: AtomicUsize = AtomicUsize::new(0);
    pub static PROMPT_SAVE: AtomicUsize = AtomicUsize::new(0);
    pub static PROMPT_GET: AtomicUsize = AtomicUsize::new(0);
    pub static WARP_SET: AtomicUsize = AtomicUsize::new(0);
    pub static WARP_GET: AtomicUsize = AtomicUsize::new(0);
    pub static META: AtomicUsize = AtomicUsize::new(0);
    pub static SELFTEST: AtomicUsize = AtomicUsize::new(0);
    pub static STATS: AtomicUsize = AtomicUsize::new(0);
    pub static HTML: AtomicUsize = AtomicUsize::new(0);
    pub static OTHER: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(c: &AtomicUsize) { c.fetch_add(1, Ordering::Relaxed); }
}
static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Reward-shaping state: the hunger/fear/curiosity sliders, the sensor warp they
/// drive, and a ring buffer of run-metadata log entries (issue #7).
mod warp {
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use std::time::{SystemTime, UNIX_EPOCH};

    /// One reward-shaping config. Values are 0.0 (off) ..= 1.0 (max warp),
    /// clamped on ingest; stored as f64 so JSON echo/log values stay clean,
    /// cast to f32 for the model-side math.
    #[derive(Clone, Copy, PartialEq, Debug)]
    pub struct Shaping {
        pub hunger: f64,
        pub fear: f64,
        pub curiosity: f64,
    }

    impl Shaping {
        pub const NEUTRAL: Shaping = Shaping { hunger: 0.0, fear: 0.0, curiosity: 0.0 };

        /// The warp itself: rescales the 8-dim sensor vector before inference.
        /// Dims 0-2 are threats (ahead/left/right), 3-6 food proximity
        /// (ahead/left/right/behind), dim 7 turbo. Fear amplifies threats,
        /// hunger amplifies food proximity, curiosity dampens threats and
        /// boosts food-behind so the worm peeks around corners. Mirrored 1:1
        /// by warpSensors() in ui/index.html — keep op order identical.
        pub fn apply(&self, s: &[f32; 8]) -> [f32; 8] {
            let fear_gain = 1.0 + 2.0 * (self.fear as f32);
            let hunger_gain = 1.0 + 2.0 * (self.hunger as f32);
            let curious_damp = 1.0 - 0.5 * (self.curiosity as f32);
            let mut out = *s;
            for i in 0..3 {
                out[i] *= fear_gain * curious_damp;
            }
            for i in 3..7 {
                out[i] *= hunger_gain;
            }
            out[6] *= 1.0 + (self.curiosity as f32);
            out
        }

        pub fn is_neutral(&self) -> bool {
            *self == Shaping::NEUTRAL
        }

        pub fn json(&self) -> serde_json::Value {
            json!({"hunger": self.hunger, "fear": self.fear, "curiosity": self.curiosity})
        }

        /// Merge a JSON object over the current state: missing/null keys keep
        /// the current value, non-numbers are rejected, values are rounded to
        /// 3 decimals and clamped into [0, 1].
        pub fn merge_json(v: &serde_json::Value, cur: Shaping) -> anyhow::Result<Shaping> {
            let field = |name: &str, cur_v: f64| -> anyhow::Result<f64> {
                match v.get(name) {
                    None | Some(serde_json::Value::Null) => Ok(cur_v),
                    Some(item) => {
                        let x = item.as_f64().ok_or_else(|| anyhow::anyhow!("{} must be a number", name))?;
                        let rounded = (x * 1000.0).round() / 1000.0;
                        Ok(rounded.clamp(0.0, 1.0))
                    }
                }
            };
            Ok(Shaping {
                hunger: field("hunger", cur.hunger)?,
                fear: field("fear", cur.fear)?,
                curiosity: field("curiosity", cur.curiosity)?,
            })
        }
    }

    /// Named slider configs — same mechanism as the UI's vibe presets.
    pub const PRESETS: [(&str, Shaping); 4] = [
        ("neutral", Shaping::NEUTRAL),
        ("glutton", Shaping { hunger: 1.0, fear: 0.0, curiosity: 0.0 }),
        ("paranoid", Shaping { hunger: 0.0, fear: 1.0, curiosity: 0.0 }),
        ("explorer", Shaping { hunger: 0.0, fear: 0.0, curiosity: 1.0 }),
    ];

    pub static CURRENT: Mutex<Shaping> = Mutex::new(Shaping::NEUTRAL);
    static LOG: Mutex<Vec<serde_json::Value>> = Mutex::new(Vec::new());
    static SEQ: AtomicU64 = AtomicU64::new(0);
    const LOG_MAX: usize = 50;

    fn now_ms() -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
    }

    /// Append a run-metadata entry (stamp seq + ts_ms into it), keeping the
    /// newest LOG_MAX entries.
    pub fn log(mut entry: serde_json::Value) {
        if let Some(obj) = entry.as_object_mut() {
            let seq = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
            obj.insert("seq".into(), json!(seq));
            obj.insert("ts_ms".into(), json!(now_ms()));
        }
        let mut log = LOG.lock().unwrap();
        log.push(entry);
        if log.len() > LOG_MAX {
            let excess = log.len() - LOG_MAX;
            log.drain(0..excess);
        }
    }

    pub fn snapshot() -> (Shaping, Vec<serde_json::Value>) {
        let current = *CURRENT.lock().unwrap();
        let log = LOG.lock().unwrap().clone();
        (current, log)
    }

    pub fn presets_json() -> Vec<serde_json::Value> {
        PRESETS.iter()
            .map(|(name, s)| json!({"name": name, "hunger": s.hunger, "fear": s.fear, "curiosity": s.curiosity}))
            .collect()
    }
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
            let (shaping, log) = warp::snapshot();
            let log_tail: Vec<&serde_json::Value> = log.iter().rev().take(5).rev().collect();
            Ok(json(200, serde_json::json!({
                "app": "worm-lab-spin",
                "kind": "spin http component (wasm32-wasip2)",
                "brains": {
                    "autopilot": {"in": 8, "hidden": 12, "out": 3, "actions": ["straight", "left", "right"]},
                    "director": {"in": 128, "hidden": 16, "logits": 14,
                        "heads": HEADS.iter().map(|(n, v)| serde_json::json!({"head": n, "values": v})).collect::<Vec<_>>()}
                },
                "reward_shaping": {
                    "dims": {
                        "hunger": "scales the food-proximity sensors (dims 3-6) — higher means visible apples pull the worm harder",
                        "fear": "amplifies the threat sensors (dims 0-2) — higher means walls, rocks and the tail scare harder",
                        "curiosity": "dampens the threat sensors and boosts food-behind (dim 6) — higher means a braver, exploring worm"
                    },
                    "range": [0.0, 1.0],
                    "current": shaping.json(),
                    "presets": warp::presets_json(),
                    "log_tail": log_tail
                },
                "endpoints": [
                    "GET /            game UI (wasm runs in your browser)",
                    "GET /healthz     liveness",
                    "GET /api         this page",
                    "GET /api/meta    model card",
                    "POST /api/step   {sensors:[8], warp?:{hunger,fear,curiosity}} -> {action,label,probs,warp}",
                    "POST /api/warp   {hunger,fear,curiosity} -> merge slider state (0..1, clamped) + log",
                    "GET /api/warp    current shaping, named presets, run log",
                    "POST /api/director {text} -> {speed,theme,walls,obstacles,food}",
                    "POST /api/director/compare {texts:[..]} -> [patches]",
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
            // Reward shaping: a per-call "warp" object merges over the stored
            // slider state (missing keys keep current); without one, inference
            // runs under whatever the sliders last set (neutral by default).
            let stored = *warp::CURRENT.lock().unwrap();
            let shaping = match v.get("warp") {
                Some(w) if !w.is_null() => warp::Shaping::merge_json(w, stored)?,
                _ => stored,
            };
            let (action, probs) = brains::step(&shaping.apply(&sensors));
            let label = ["straight", "left", "right"][action];
            warp::log(serde_json::json!({
                "source": "step",
                "warp": shaping.json(),
                "warped": !shaping.is_neutral(),
                "action": action,
                "label": label
            }));
            let mut out = serde_json::json!({"action": action, "label": label, "probs": probs});
            out["warp"] = shaping.json();
            Ok(json(200, out))
        }
        ("POST", "/api/warp") => {
            stats::bump(&stats::WARP_SET);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let stored = *warp::CURRENT.lock().unwrap();
            let next = warp::Shaping::merge_json(&v, stored)?;
            *warp::CURRENT.lock().unwrap() = next;
            warp::log(serde_json::json!({
                "source": "warp_set",
                "hunger": next.hunger,
                "fear": next.fear,
                "curiosity": next.curiosity
            }));
            let (_, log) = warp::snapshot();
            Ok(json(200, serde_json::json!({
                "hunger": next.hunger,
                "fear": next.fear,
                "curiosity": next.curiosity,
                "logged": true,
                "log_size": log.len()
            })))
        }
        ("GET", "/api/warp") => {
            stats::bump(&stats::WARP_GET);
            let (current, log) = warp::snapshot();
            Ok(json(200, serde_json::json!({
                "current": current.json(),
                "range": [0.0, 1.0],
                "presets": warp::presets_json(),
                "log": log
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
            let mut warp_ok = 0usize;
            let mut wdetails = Vec::new();
            // identity: a neutral warp leaves the sensor vector and action untouched
            for (s, want) in SELFTEST_SENSORS {
                let warped = warp::Shaping::NEUTRAL.apply(&s);
                let ok = warped == s && brains::step(&warped).0 == want;
                warp_ok += ok as usize;
                wdetails.push(serde_json::json!({"kind": "identity", "sensors": s, "want": want, "ok": ok}));
            }
            // flips: a non-neutral warp steers the action to the recorded target
            for (s, wv, want_plain, want_warped) in SELFTEST_WARPS {
                let shaping = warp::Shaping { hunger: wv[0] as f64, fear: wv[1] as f64, curiosity: wv[2] as f64 };
                let plain = brains::step(&s).0;
                let warped = brains::step(&shaping.apply(&s)).0;
                let ok = plain == want_plain && warped == want_warped && warped != plain;
                warp_ok += ok as usize;
                wdetails.push(serde_json::json!({
                    "kind": "flip", "sensors": s, "warp": wv,
                    "plain": plain, "warped": warped,
                    "want_plain": want_plain, "want_warped": want_warped, "ok": ok
                }));
            }
            Ok(json(200, serde_json::json!({
                "prompts": {"passed": prompts_ok, "total": CURATED.len()},
                "sensors": {"passed": sensors_ok, "total": SELFTEST_SENSORS.len()},
                "warp": {"passed": warp_ok, "total": wdetails.len()},
                "prompt_details": details,
                "sensor_details": sdetails,
                "warp_details": wdetails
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
                "warp_set": stats::WARP_SET.load(Ordering::Relaxed),
                "warp_get": stats::WARP_GET.load(Ordering::Relaxed),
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
<li><code>curl -X POST HOST/api/warp -d '{"hunger":1,"fear":0,"curiosity":0}'</code> then re-run <code>/api/step</code> — the sliders warp sensors pre-inference; <code>curl HOST/api/warp</code> shows current state, presets and the run log</li>
<li><code>curl -X POST HOST/api/step -d '{"sensors":[1,0,0,1,0,0,0,0],"warp":{"fear":1}}'</code> — per-call warp override</li>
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
