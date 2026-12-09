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
/// The original 2D client — legacy v1, kept for side-by-side comparison at `/legacy`.
const LEGACY_UI: &str = include_str!("../ui/legacy.html");
/// Legacy v2 exhibit host page — Rust/wgpu renderer with its sky, cloud-genera
/// and aura FX passes, kept for side-by-side comparison at /rust like /legacy
/// (v1); the product client is ui/index.html.
const RUST_UI: &str = include_str!("../ui/rust.html");
/// Bundled ES-module client (esbuild; see ui/package.json). Embedded at
/// compile time so the scratch image needs no static file layer. Rebuild
/// with `npm --prefix ui run build` before `cargo build`.
const UI_BUNDLE: &str = include_str!("../ui/dist/bundle.js");
/// Upstreams for /llm-status: Prometheus metrics from Dusk's two local
/// inference engines. The browser can't poll them directly (no CORS headers,
/// and the game page is https so an http:// endpoint would be mixed-content
/// blocked), so the component fetches them server-side — allowed via
/// allowed_outbound_hosts in spin.toml — and reduces them to the gauges the
/// client's LLM-reactive mode needs. ?engine=halogen|vllm|all picks which
/// model drives the worm; "all" (the default) sums in-flight workers.
const HALOGEN_METRICS_URL: &str = "http://framework.alligator-darter.ts.net:8731/metrics";
const VLLM_METRICS_URL: &str = "http://framework.alligator-darter.ts.net:8100/metrics";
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
        ("GET", "/llm-status") => llm_status(engine_of(req.uri().query())).await,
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
                    "GET /llm-status  inference activity proxy — ?engine=halogen|vllm|all (default all)",
                    "GET /api         this page",
                    "GET /legacy      legacy v1 — the original 2D client",
                    "GET /rust        legacy v2 — Rust/wgpu voxel renderer (sky, cloud genera, aura FX)",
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
        // Bundled client (esbuild output, embedded at compile time).
        ("GET", "/dist/bundle.js") => {
            stats::bump(&stats::OTHER);
            resp(200, "text/javascript; charset=utf-8", UI_BUNDLE.to_string())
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

/// First numeric value on a `name value` metrics line. The name must be
/// followed by a space or `{` so e.g. "requests_processing" never matches a
/// longer "requests_processing_total". None of the gauges we read carry
/// labels, so the value is simply the first whitespace-separated token.
fn metric_value(text: &str, name: &str) -> Option<f64> {
    for line in text.lines() {
        let Some(rest) = line.strip_prefix(name) else { continue };
        if !rest.starts_with(' ') && !rest.starts_with('{') { continue; }
        if let Some(v) = rest.trim_start().split_whitespace().next() {
            if let Ok(f) = v.parse::<f64>() { return Some(f); }
        }
    }
    None
}

/// Sum of every series whose metric name matches exactly, labels included.
/// vLLM exports per-model gauges like
/// `vllm:num_requests_running{model_name="..."}`; the value is the LAST
/// whitespace-separated token (Prometheus layout: name labels value).
fn metric_sum(text: &str, name: &str) -> f64 {
    let mut total = 0.0;
    for line in text.lines() {
        let Some(rest) = line.strip_prefix(name) else { continue };
        if !rest.starts_with(' ') && !rest.starts_with('{') { continue; }
        if let Some(v) = rest.trim_start().split_whitespace().next_back() {
            if let Ok(f) = v.parse::<f64>() { total += f; }
        }
    }
    total
}

async fn fetch_metrics(url: &str) -> anyhow::Result<String> {
    let resp = spin_sdk::http::get(url).await?;
    let collected = resp.into_body().collect().await?;
    Ok(String::from_utf8_lossy(&collected.to_bytes()).into_owned())
}

fn halogen_gauges(text: &str) -> serde_json::Value {
    serde_json::json!({
        "ok": true,
        "workers": metric_value(text, "llamacpp:requests_processing").unwrap_or(0.0),
        "deferred": metric_value(text, "llamacpp:requests_deferred").unwrap_or(0.0),
        "kv_waiting": metric_value(text, "halogen:kv_pool_waiting_for_room").unwrap_or(0.0),
        "busy_for": metric_value(text, "halogen:busy_for_seconds").unwrap_or(0.0),
        "engine_up": metric_value(text, "halogen:engine_up").unwrap_or(0.0),
    })
}

fn vllm_gauges(text: &str) -> serde_json::Value {
    serde_json::json!({
        "ok": true,
        // Metrics scraped => the server is serving => engine up (vLLM has no
        // engine_up gauge; a dead engine simply fails the fetch).
        "engine_up": 1.0,
        "workers": metric_sum(text, "vllm:num_requests_running"),
        "deferred": metric_sum(text, "vllm:num_requests_waiting"),
    })
}

/// Which engine source the client asked for. Unknown/missing -> "all"
/// (fail open to both local models rather than silently freezing the worm).
fn engine_of(query: Option<&str>) -> &'static str {
    for part in query.unwrap_or("").split('&') {
        if let Some(v) = part.strip_prefix("engine=") {
            if v == "halogen" { return "halogen"; }
            if v == "vllm" { return "vllm"; }
        }
    }
    "all"
}

/// Same-origin proxy for inference activity: {ok, engine, workers, deferred,
/// kv_waiting, busy_for, engine_up, sources}. engine=halogen|vllm|all.
/// Unreachable upstreams degrade to {ok:false} for that source — the client
/// keeps its current behavior rather than punishing the game for a telemetry
/// failure.
async fn llm_status(engine: &str) -> anyhow::Result<WasipResponse> {
    let halogen_text = if engine != "vllm" { fetch_metrics(HALOGEN_METRICS_URL).await.ok() } else { None };
    let vllm_text = if engine != "halogen" { fetch_metrics(VLLM_METRICS_URL).await.ok() } else { None };
    let halogen = halogen_text.as_deref().map(halogen_gauges)
        .unwrap_or_else(|| serde_json::json!({"ok": false}));
    let vllm = vllm_text.as_deref().map(vllm_gauges)
        .unwrap_or_else(|| serde_json::json!({"ok": false}));

    let num = |v: &serde_json::Value, key: &str| v.get(key).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let is_ok = |v: &serde_json::Value| v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false);

    let value = match engine {
        "halogen" => halogen.clone(),
        "vllm" => vllm.clone(),
        _ => serde_json::json!({
            "ok": is_ok(&halogen) || is_ok(&vllm),
            "workers": num(&halogen, "workers") + num(&vllm, "workers"),
            "deferred": num(&halogen, "deferred") + num(&vllm, "deferred"),
            "kv_waiting": num(&halogen, "kv_waiting"),
            "busy_for": num(&halogen, "busy_for"),
            // Either engine breathing counts as alive — the worm only needs
            // a pulse from one model to keep moving.
            "engine_up": if num(&halogen, "engine_up") > 0.0 || is_ok(&vllm) { 1.0 } else { 0.0 },
        }),
    };

    let mut map = match value {
        serde_json::Value::Object(m) => m,
        other => serde_json::json!({ "value": other }).as_object().cloned().unwrap_or_default(),
    };
    map.insert("engine".to_string(), serde_json::json!(engine));
    map.insert("sources".to_string(), serde_json::json!({ "halogen": halogen, "vllm": vllm }));
    json(200, serde_json::Value::Object(map))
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
