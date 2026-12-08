//! Worm Lab brains as a Spin HTTP component.
//! The two trained MLPs (autopilot + environment director) behind a JSON API,
//! plus the Rust/wgpu voxel renderer page, a batch compare endpoint, a
//! self-test, request stats, and a rolling prompt board.
use http_body_util::{BodyExt, Full};
use spin_sdk::http::{IntoResponse, Request, Response, StatusCode};
use spin_sdk::http_service;
use std::sync::atomic::Ordering;
use std::sync::Mutex;

mod brains;
mod weights;
mod weights_director;

/// Concrete WASI HTTP response type. Text and binary asset routes share this
/// one handler return type: every branch converts its `http::Response<_>` via
/// `IntoResponse::into_response`.
type WasipResponse = spin_sdk::wasip3::http::types::Response;

const UI: &str = include_str!("../ui/index.html");
/// Rust voxel renderer (issue #3): the wasm-bindgen glue + module generated
/// from the `renderer/` crate. Committed like the other build artifacts
/// (`weights.rs`, the legacy page's embedded brain wasm) so CI and `spin up`
/// need no extra build steps. Rebuild instructions: README, "How the Rust
/// renderer works".
const RENDERER_GLUE: &str = include_str!("../ui/renderer/worm_renderer.js");
const RENDERER_WASM: &[u8] = include_bytes!("../ui/renderer/worm_renderer_bg.wasm");
/// The original 2D client, kept for side-by-side comparison at `/legacy`.
const LEGACY_UI: &str = include_str!("../ui/legacy.html");
/// Rust/wgpu voxel renderer host page (WIP) — served at /rust while the
/// catalogue port lands on this engine.
const RUST_UI: &str = include_str!("../ui/rust.html");
/// ES modules of the split client (PR #29), served under /src/. Kept embedded
/// like the other UI assets so the scratch image needs no static file layer.
const UI_MODULES: [(&str, &str); 30] = [
    ("/src/audio.js", include_str!("../ui/src/audio.js")),
    ("/src/data.js", include_str!("../ui/src/data.js")),
    ("/src/decor/arctic.js", include_str!("../ui/src/decor/arctic.js")),
    ("/src/decor/christmas.js", include_str!("../ui/src/decor/christmas.js")),
    ("/src/decor/cyber.js", include_str!("../ui/src/decor/cyber.js")),
    ("/src/decor/desert.js", include_str!("../ui/src/decor/desert.js")),
    ("/src/decor/diwali.js", include_str!("../ui/src/decor/diwali.js")),
    ("/src/decor/dusk.js", include_str!("../ui/src/decor/dusk.js")),
    ("/src/decor/easter.js", include_str!("../ui/src/decor/easter.js")),
    ("/src/decor/garden.js", include_str!("../ui/src/decor/garden.js")),
    ("/src/decor/halloween.js", include_str!("../ui/src/decor/halloween.js")),
    ("/src/decor/index.js", include_str!("../ui/src/decor/index.js")),
    ("/src/decor/july4.js", include_str!("../ui/src/decor/july4.js")),
    ("/src/decor/lunar.js", include_str!("../ui/src/decor/lunar.js")),
    ("/src/decor/matrix.js", include_str!("../ui/src/decor/matrix.js")),
    ("/src/decor/newyear.js", include_str!("../ui/src/decor/newyear.js")),
    ("/src/decor/stpatrick.js", include_str!("../ui/src/decor/stpatrick.js")),
    ("/src/decor/thanksgiving.js", include_str!("../ui/src/decor/thanksgiving.js")),
    ("/src/decor/valentine.js", include_str!("../ui/src/decor/valentine.js")),
    ("/src/decor/volcano.js", include_str!("../ui/src/decor/volcano.js")),
    ("/src/game.js", include_str!("../ui/src/game.js")),
    ("/src/main.js", include_str!("../ui/src/main.js")),
    ("/src/pilot.js", include_str!("../ui/src/pilot.js")),
    ("/src/renderer.js", include_str!("../ui/src/renderer.js")),
    ("/src/rigs/citylife.js", include_str!("../ui/src/rigs/citylife.js")),
    ("/src/rigs/cyber.js", include_str!("../ui/src/rigs/cyber.js")),
    ("/src/rigs/fireworks.js", include_str!("../ui/src/rigs/fireworks.js")),
    ("/src/rigs/skyclouds.js", include_str!("../ui/src/rigs/skyclouds.js")),
    ("/src/toast.js", include_str!("../ui/src/toast.js")),
    ("/src/wasm-binary.js", include_str!("../ui/src/wasm-binary.js")),
];
/// Director head names + value strings — the /api/director and /api/meta wire
/// contract; must match the renderer's world_axis! enums exactly.
const HEADS: [(&str, &[&str]); 9] = [
    ("speed", &["SLOW", "NORMAL", "TURBO"]),
    ("theme", &["CYBER", "MATRIX", "GARDEN", "VOLCANO", "ARCTIC", "DUSK", "CHRISTMAS", "HALLOWEEN", "THANKSGIVING", "NEWYEAR", "VALENTINE", "STPATRICK", "EASTER", "JULY4", "LUNAR", "DIWALI"]),
    ("walls", &["SOLID", "WRAP"]),
    ("obstacles", &["CLEAR", "MAZE"]),
    ("food", &["SINGLE", "FEAST", "FRENZY"]),
    ("atmosphere", &["CLEAR", "RAIN", "STORM", "HURRICANE", "FOG", "WETFOG", "EERIE", "SNOW", "SNOWSTORM", "LAVARAIN", "EMBERFALL", "PETALS", "FIREFLIES", "AURORA", "METEORS", "ASHFALL"]),
    ("scene", &["PLAZA", "CITY", "CANYON", "DESERT", "OCEAN", "SPACE", "FOREST", "MOUNTAIN"]),
    ("clouds", &["NONE", "CIRRUS", "CIRROCUMULUS", "CIRROSTRATUS", "ALTOCUMULUS", "ALTOSTRATUS", "NIMBOSTRATUS", "CUMULUS", "STRATUS", "STRATOCUMULUS", "CUMULONIMBUS"]),
    ("time", &["DAWN", "DAY", "GOLDEN", "TWILIGHT", "NIGHT", "MIDNIGHT", "BLUE"]),
];
/// Curated prompts + expected head indices, straight from the build script.
/// v1 prompts label the original 5 axes (prefix-compared); v3 prompts are
/// nine-axis compounds that lock the cosmetic axes into the selftest
/// (full-length compared). Index order = HEADS order in this file.
const CURATED: [(&str, &[usize]); 16] = [
    ("cyberpunk neon turbo with a feast of apples and wrap walls", &[2, 0, 1, 0, 1]),
    ("slow peaceful garden with rock obstacles and single apple", &[0, 2, 0, 1, 0]),
    ("volcano lava maze with solid walls and turbo speed", &[2, 3, 0, 1, 0]),
    ("matrix hacker terminal with food frenzy and portal wrap edges", &[1, 1, 1, 0, 2]),
    ("make it super fast neon arcade with tons of apples and no walls", &[2, 0, 1, 0, 2]),
    ("calm zen nature forest with open flat board and one apple", &[0, 2, 1, 0, 0]),
    ("fire inferno dungeon with barriers and rapid overdrive", &[2, 3, 0, 1, 1]),
    ("retro green code mode steady speed classic", &[1, 1, 0, 0, 0]),
    ("calm cyber deep space at blue hour under the aurora with cloudless sky, solid walls, no obstacles and one apple", &[0, 0, 0, 0, 0, 13, 5, 0, 6]),
    ("slow dusk desert canyon at golden hour with clear skies, no clouds, wrap walls, open board and a feast of apples", &[0, 5, 1, 0, 1, 0, 2, 0, 2]),
    ("slow arctic ocean at midnight with snowstorm and cumulonimbus clouds, solid walls, maze hazards and a feast of apples", &[0, 4, 0, 1, 1, 8, 4, 10, 5]),
    ("steady ocean at dusk with drizzle, altostratus clouds, portal walls, no hazards and a feast of apples", &[1, 5, 1, 0, 1, 1, 4, 5, 3]),
    ("zen garden forest at dawn with petals, cirrus clouds, solid walls, no traps and a single apple", &[0, 2, 0, 0, 0, 11, 6, 1, 0]),
    ("turbo downtown at night with clear skies, fourth of july celebration, puffy cumulus clouds, wrap walls, rocky obstacles and tons of apples", &[2, 13, 1, 1, 2, 0, 1, 7, 4]),
    ("slow halloween haunted forest at midnight with eerie fog, no clouds, solid walls, maze hazards and a single apple", &[0, 7, 0, 1, 0, 6, 6, 0, 5]),
    ("turbo christmas plaza at dawn with falling snow, cirrus clouds, wrap walls, no obstacles and tons of apples", &[2, 6, 1, 0, 2, 7, 0, 1, 0]),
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
    pub static OTHER: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(c: &AtomicUsize) { c.fetch_add(1, Ordering::Relaxed); }
}
static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[http_service]
async fn handle(req: Request) -> anyhow::Result<WasipResponse> {
    stats::TOTAL.fetch_add(1, Ordering::Relaxed);
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    match (method.as_str(), path.as_str()) {
        ("GET", "/") | ("GET", "/index.html") => {
            stats::bump(&stats::HTML);
            html(&with_banner(UI))
        }
        ("GET", "/healthz") => json(200, serde_json::json!({"status": "ok", "app": "worm-lab-spin"})),
        ("GET", "/api") => {
            stats::bump(&stats::HTML);
            html(API_PAGE)
        }
        ("GET", "/legacy") | ("GET", "/legacy.html") => {
            stats::bump(&stats::HTML);
            html(LEGACY_UI)
        }
        ("GET", "/rust") | ("GET", "/rust.html") => {
            stats::bump(&stats::HTML);
            html(RUST_UI)
        }
        // Rust voxel renderer assets (issue #3). The glue fetches the wasm
        // module relative to its own URL, so both live under /renderer/.
        ("GET", "/renderer/worm_renderer.js") => {
            stats::bump(&stats::OTHER);
            resp(200, "text/javascript; charset=utf-8", RENDERER_GLUE.to_string())
        }
        ("GET", "/renderer/worm_renderer_bg.wasm") => {
            stats::bump(&stats::OTHER);
            bin(200, "application/wasm", RENDERER_WASM)
        }
        ("GET", "/api/meta") => {
            stats::bump(&stats::META);
            json(200, serde_json::json!({
                "app": "worm-lab-spin",
                "kind": "spin http component (wasm32-wasip2)",
                "brains": {
                    "autopilot": {"in": 8, "hidden": 12, "out": 3, "actions": ["straight", "left", "right"]},
                    "director": {"in": 128, "hidden": 32, "logits": 68,
                        "heads": HEADS.iter().map(|(n, v)| serde_json::json!({"head": n, "values": v})).collect::<Vec<_>>()}
                },
                "endpoints": [
                    "GET /            game UI — theme-driven voxel client",
                    "GET /healthz     liveness",
                    "GET /api         this page",
                    "GET /legacy      the original 2D client",
                    "GET /rust        Rust/wgpu voxel renderer (WIP port)",
                    "GET /renderer/worm_renderer.js      wasm-bindgen glue for the Rust renderer",
                    "GET /renderer/worm_renderer_bg.wasm the Rust renderer wasm module",
                    "GET /api/meta    model card",
                    "POST /api/step   {sensors:[8]} -> {action,label,probs}",
                    "POST /api/director {text} -> {speed,theme,walls,obstacles,food,atmosphere,scene,clouds,time}",
                    "POST /api/director/compare {texts:[..]} -> [patches]",
                    "GET /api/selftest  curated-prompt + sensor parity check",
                    "GET /api/stats   in-component request counters",
                    "POST /api/prompt  {text} -> append to prompt board",
                    "GET /api/prompt   last 10 prompt-board entries"
                ],
                "provenance": "autopilot ported from build_worm_wasm.py (seeds 7 and 123); director trained by train/build_worm_brains.py on the world-catalog vocabulary"
            }))
        }
        ("POST", "/api/step") => {
            stats::bump(&stats::STEP);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let sensors = parse_sensors(&v)?;
            let (action, probs) = brains::step(&sensors);
            let label = ["straight", "left", "right"][action];
            json(200, serde_json::json!({"action": action, "label": label, "probs": probs}))
        }
        ("POST", "/api/director") => {
            stats::bump(&stats::DIRECTOR);
            let body = read_body(req).await?;
            let v: serde_json::Value = serde_json::from_slice(&body)?;
            let text = v.get("text").and_then(|t| t.as_str()).unwrap_or("");
            json(200, director_patch(text))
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
            json(200, serde_json::Value::Array(out))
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
            json(201, serde_json::json!({"saved": true, "board_size": board.len()}))
        }
        ("GET", "/api/prompt") => {
            stats::bump(&stats::PROMPT_GET);
            let board = PROMPTS.lock().unwrap();
            let entries: Vec<serde_json::Value> = board.iter().filter_map(|s| serde_json::from_str(s).ok()).collect();
            json(200, serde_json::json!({"entries": entries}))
        }
        ("GET", "/api/selftest") => {
            stats::bump(&stats::SELFTEST);
            let mut prompts_ok = 0usize;
            let mut details = Vec::new();
            for (text, want) in CURATED {
                let got = brains::director(text);
                // v1 prompts label the original 5 axes (prefix); v3 prompts carry
                // full 9-axis expectations. Compare exactly want.len() heads.
                let ok = &got[..want.len()] == want;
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
            json(200, serde_json::json!({
                "prompts": {"passed": prompts_ok, "total": CURATED.len()},
                "sensors": {"passed": sensors_ok, "total": SELFTEST_SENSORS.len()},
                "prompt_details": details,
                "sensor_details": sdetails
            }))
        }
        ("GET", "/api/stats") => {
            stats::bump(&stats::STATS);
            json(200, serde_json::json!({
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
            }))
        }
        // ES modules of the split client. Embedded at compile time (UI_MODULES)
        // so the scratch image needs no static file layer.
        ("GET", p) if p.starts_with("/src/") && p.ends_with(".js") => {
            stats::bump(&stats::OTHER);
            match UI_MODULES.iter().find(|(mpath, _)| *mpath == p) {
                Some((_, body)) => resp(200, "text/javascript; charset=utf-8", body.to_string()),
                None => json(404, serde_json::json!({"error": "not found", "path": path})),
            }
        }
        _ => {
            stats::bump(&stats::OTHER);
            json(404, serde_json::json!({"error": "not found", "path": path}))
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
<li><code>curl -X POST HOST/api/director -d '{"text":"snowstorm lunar new year at midnight over the city"}'</code></li>
<li><code>curl -X POST HOST/api/step -d '{"sensors":[1,0,0,1,0,0,0,0]}'</code></li>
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

fn resp(status: u16, ctype: &str, body: String) -> anyhow::Result<WasipResponse> {
    Ok(Response::builder()
        .status(status)
        .header("content-type", ctype)
        .header("access-control-allow-origin", "*")
        .body(body)
        .unwrap()
        .into_response()?)
}

fn html(body: &str) -> anyhow::Result<WasipResponse> { resp(200, "text/html; charset=utf-8", body.to_string()) }

fn json(status: u16, value: serde_json::Value) -> anyhow::Result<WasipResponse> {
    resp(status, "application/json", serde_json::to_string(&value).unwrap())
}

/// Single-chunk binary response (the renderer wasm module). `&'static [u8]`
/// (from `include_bytes!`) satisfies `http_body_util::Full`'s `Buf` bound —
/// no extra deps and no base64 wire bloat.
fn bin(status: u16, ctype: &str, bytes: &'static [u8]) -> anyhow::Result<WasipResponse> {
    Ok(Response::builder()
        .status(status)
        .header("content-type", ctype)
        .header("access-control-allow-origin", "*")
        .body(Full::new(bytes))
        .unwrap()
        .into_response()?)
}

// silence unused warnings for helpers kept for parity with the template shape
#[allow(dead_code)]
fn _unused(_: StatusCode) {}
