//! Worm Lab brains as a Spin HTTP component.
//! The two trained MLPs (autopilot + environment director) behind a JSON API,
//! plus the Rust/wgpu voxel renderer page, a batch compare endpoint, a
//! self-test, request stats, a rolling prompt board, and headless living
//! worlds (worm#65: lazy-tick simulation persisted to the Spin key-value
//! store, served at /api/world/:theme).
use http_body_util::{BodyExt, Full};
use spin_sdk::http::{IntoResponse, Request, Response, StatusCode};
use spin_sdk::http_service;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::Duration;

mod autopilot_selftest;
mod brains;
/// Bounded landmark clock (worm#172): pure state + reducer for the epic H
/// living-landmark projects. Wired into the world checkpoint and the
/// `living.landmark` snapshot block by worm#174 (H2); H3 (worm#175)
/// hydrates it read-only in the client.
pub mod landmark;
mod weights;
mod weights_director;
mod world_journal;
mod world_sim;

use world_sim::World;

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
/// worm#112 NPC World Journal upstream: the local inference endpoint already
/// allowlisted in spin.toml (OpenAI-compatible chat completions). Verified
/// live 2026-12-12: ~2 s for a 200-token entry with thinking disabled.
const JOURNAL_LLM_URL: &str = "http://framework.alligator-darter.ts.net:8731/v1/chat/completions";
/// Model id served on :8731 — documents intent (the endpoint is a
/// llama.cpp-style server that answers regardless of the id sent).
const JOURNAL_LLM_MODEL: &str = "halogen-qwen3.8-flash-next";

/// In-flight journal generations keyed "{theme}/{seed}" — a call-level bound
/// on duplicate LLM work when two snapshot polls for the same world race the
/// same day. The state-level guard is World::push_journal_entry's day
/// re-check; this only avoids burning a second inference call.
static JOURNAL_INFLIGHT: std::sync::LazyLock<Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(|| Mutex::new(std::collections::HashSet::new()));

/// Claim the journal-generation slot for a world key; false when one is
/// already in flight (the losing request just serves the cached state).
fn journal_slot_claim(key: &str) -> bool {
    JOURNAL_INFLIGHT.lock().unwrap().insert(key.to_string())
}

fn journal_slot_release(key: &str) {
    JOURNAL_INFLIGHT.lock().unwrap().remove(key);
}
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
// The autopilot sensor battery moved to src/autopilot_selftest.rs (generated by
// train/build_autopilot_brain.py --train): AUTO_SELFTEST_NATIVE (12-dim v2
// invariant probes). GET /api/selftest runs it.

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
    pub static WORLD: AtomicUsize = AtomicUsize::new(0);
    pub static HTML: AtomicUsize = AtomicUsize::new(0);
    pub static OTHER: AtomicUsize = AtomicUsize::new(0);
    pub fn bump(c: &AtomicUsize) { c.fetch_add(1, Ordering::Relaxed); }
}
static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// In-memory headless worlds (worm#65), keyed "{theme}/{seed}". The registry
/// is a cache in front of the authoritative KV checkpoint: worlds are advanced
/// lazily on request and checkpointed after any advance. Registered worlds
/// are never evicted; once the registry is full, further worlds are served
/// transiently (KV load → advance → checkpoint → respond) — see world_route.
const MAX_WORLDS: usize = 16;
static WORLDS: std::sync::LazyLock<Mutex<HashMap<String, World>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

#[http_service]
async fn handle(req: Request) -> anyhow::Result<WasipResponse> {
    stats::TOTAL.fetch_add(1, Ordering::Relaxed);
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    // Headless worlds (worm#65): /api/world/:theme[/stream] — prefix-routed
    // before the exact-match table below. worm#274: POST /api/world/:theme/force
    // is the controlled debug/harness seam (force a weather front, or the
    // landmark's next visible event).
    if let Some(rest) = path.strip_prefix("/api/world/") {
        match method.as_str() {
            "GET" => return world_route(rest, req.uri().query()).await,
            "POST" => {
                if let Some(theme) = rest.strip_suffix("/force") {
                    let query = req.uri().query().map(str::to_string);
                    return world_force_route(theme, query.as_deref(), req).await;
                }
            }
            _ => {}
        }
    }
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
                    "autopilot": {"in": 12, "hidden": 16, "out": 3, "actions": ["straight", "left", "right"]},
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
                    "POST /api/step   {sensors:[12]} -> {action,label,probs} (12-dim v2 contract; 8-dim v1 callers dropped per #64)",
                    "POST /api/director {text} -> {speed,theme,walls,obstacles,food,atmosphere,scene,clouds,time}",
                    "POST /api/director/compare {texts:[..]} -> [patches]",
                    "GET /api/selftest  curated-prompt + sensor parity check",
                    "GET /api/stats   in-component request counters",
                    "GET /api/world/:theme        headless world snapshot — ?seed=N (default: FNV-1a of the theme)",
                    "GET /api/world/:theme/stream spectator feed — ?since=<tick>&wait_ms=0..3000 (bounded long-poll)",
                    "POST /api/world/:theme/force  worm#274 debug seam — {front:\"<WEATHER>\"} opens a front now, {event:\"next\"} lands the landmark's next visible change (?seed=N)",
                    "POST /api/prompt  {text} -> append to prompt board",
                    "GET /api/prompt   last 10 prompt-board entries"
                ],
                "provenance": "autopilot trained by train/build_autopilot_brain.py (worm#64: 12-dim v2 sensors, oracle + stuck-corpus escape pairs, one run emits src/weights.rs + ui/src/autopilot-weights.js); director trained by train/build_worm_brains.py on the world-catalog vocabulary"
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
            // worm#64 autopilot battery: 12-dim v2 invariant probes. Expected
            // actions are the trained net's argmax (train/build_autopilot_brain.py
            // invariant probes). This is also the parity check that / and
            // /api/step run the same weights (the client half is
            // ui/src/pilot.js::runPilotStep over ui/src/autopilot-weights.js,
            // emitted from the same training run).
            let mut sensors_ok = 0usize;
            let mut sensors_total = 0usize;
            let mut sdetails = Vec::new();
            for (name, s, want) in autopilot_selftest::AUTO_SELFTEST_NATIVE {
                let (got, _) = brains::step(&s);
                let ok = got == want;
                sensors_ok += ok as usize;
                sensors_total += 1;
                sdetails.push(serde_json::json!({"kind": "native", "name": name, "sensors": s, "want": want, "got": got, "ok": ok}));
            }
            json(200, serde_json::json!({
                "prompts": {"passed": prompts_ok, "total": CURATED.len()},
                "sensors": {"passed": sensors_ok, "total": sensors_total},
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
                "world": stats::WORLD.load(Ordering::Relaxed),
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
<li><code>curl -X POST HOST/api/step -d '{"sensors":[0,0,0,0,0,0,1,0,0,0,0,1]}'</code></li>
<li><code>curl -X POST HOST/api/director/compare -d '{"texts":["slow zen garden","turbo cyberpunk feast"]}'</code></li>
<li><code>curl HOST/api/selftest</code> &middot; <code>curl HOST/api/meta</code> &middot; <code>curl HOST/api/stats</code></li>
<li><code>curl -X POST HOST/api/prompt -d '{"text":"matrix hacker terminal with food frenzy"}'</code> then <code>curl HOST/api/prompt</code></li>
<li>Headless living worlds (worm#65): <code>curl HOST/api/world/CYBER</code> &middot; <code>curl 'HOST/api/world/CYBER/stream?wait_ms=1000'</code> &middot; <code>curl HOST/api/world/CYBER?seed=42</code></li>
</ul>
<p><a href="./">back to the game</a></p>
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

// ---------------------------------------------------------------------------
// Headless worlds (worm#65)
// ---------------------------------------------------------------------------

/// Monotonic clock in milliseconds — the only time source for lazy ticks.
/// Its epoch is host-defined, so anchors are only meaningful within a
/// process; `World::recover` re-anchors after a checkpoint load.
fn monotonic_now_ms() -> u64 {
    spin_sdk::wasip3::clocks::monotonic_clock::now() / 1_000_000
}

/// Wall clock (epoch ms) — stable across processes and instances, so it is
/// the only clock that can measure downtime between checkpoint saves
/// (`World::recover` catches the world up on it).
fn wall_now_ms() -> u64 {
    let now = spin_sdk::wasip3::clocks::system_clock::now();
    let secs = now.seconds.max(0) as u64;
    secs.saturating_mul(1000) + u64::from(now.nanoseconds) / 1_000_000
}

/// Theme vocabulary straight from the HEADS wire contract (single source of
/// truth shared with /api/meta and the client).
fn theme_values() -> &'static [&'static str] {
    HEADS.iter().find(|(n, _)| *n == "theme").map(|(_, v)| *v).unwrap_or(&[])
}

fn known_theme(t: &str) -> bool {
    theme_values().contains(&t)
}

/// Default world seed per theme: FNV-1a of the theme name (the same constant
/// the director featurizer uses), so every theme gets a distinct default
/// world. `?seed=` overrides.
fn default_seed(theme: &str) -> i32 {
    let mut h: u32 = 2166136261;
    for b in theme.as_bytes() {
        h = (h ^ (*b as u32)).wrapping_mul(16777619);
    }
    h as i32
}

/// First value of a `name=value` query parameter (engine_of style).
fn query_param<'q>(query: Option<&'q str>, name: &str) -> Option<&'q str> {
    for part in query.unwrap_or("").split('&') {
        if let Some(v) = part.strip_prefix(name).and_then(|v| v.strip_prefix('=')) {
            return Some(v);
        }
    }
    None
}

async fn load_world(key: &str) -> anyhow::Result<Option<World>> {
    let store = spin_sdk::key_value::Store::open_default().await?;
    match store.get(key).await? {
        Some(bytes) => Ok(Some(World::from_checkpoint(&String::from_utf8(bytes)?)?)),
        None => Ok(None),
    }
}

async fn save_world(key: &str, checkpoint: &str) -> anyhow::Result<()> {
    let store = spin_sdk::key_value::Store::open_default().await?;
    store.set(key, checkpoint.as_bytes()).await?;
    Ok(())
}

/// Surface a failed checkpoint save on the served body (worm#174 honest
/// persistence): the response's `persistence.kv` degrades to the error
/// instead of claiming durability the KV store did not grant. The body was
/// already built under the registry lock; patching the owned `Value` after
/// the lock is released keeps the await-free lock discipline intact.
fn mark_kv_save_failed(body: &mut serde_json::Value, err: &anyhow::Error) {
    if let Some(obj) = body.as_object_mut() {
        obj.insert(
            "persistence".to_string(),
            serde_json::json!({ "kv": format!("error: {err}") }),
        );
    }
}

/// worm#112: generate one NPC World Journal entry — the local inference
/// endpoint when it answers, the deterministic template otherwise (the
/// fallback is an acceptance contract for an offline upstream, never an
/// error path). Prompt assembly + template logic live in world_journal.rs;
/// this is the async fetch half.
async fn generate_journal_entry(
    facts: &world_journal::JournalFacts,
    day: u64,
    wall_now_ms: u64,
) -> world_journal::JournalEntry {
    let payload = serde_json::json!({
        "model": JOURNAL_LLM_MODEL,
        "messages": [
            { "role": "system", "content": world_journal::SYSTEM_PROMPT },
            { "role": "user", "content": world_journal::build_prompt(facts) },
        ],
        "max_tokens": world_journal::LLM_MAX_TOKENS,
        "temperature": world_journal::LLM_TEMPERATURE,
        "stream": false,
        // The endpoint reasons by default (reasoning_effort xhigh); a
        // journal entry needs speed, not deliberation.
        "chat_template_kwargs": { "enable_thinking": false },
    });
    let text = match journal_llm_completion(&payload.to_string()).await {
        Some(content) => world_journal::sanitize_text(&content),
        None => None,
    };
    let (text, source) = match text {
        Some(t) => (t, "llm"),
        None => (world_journal::template_entry(facts), "template"),
    };
    world_journal::JournalEntry {
        day,
        wall_ms: wall_now_ms,
        author: facts.author_name.clone(),
        archetype: facts.author_archetype.clone(),
        text,
        source: source.to_string(),
    }
}

/// One chat-completions call: `Some(assistant content)` on HTTP 200 with a
/// parseable `choices[0].message.content`; `None` on any failure (offline,
/// non-200, malformed body — the caller falls back to the template).
/// Content-Type is required by the endpoint (verified: 400 without it),
/// which spin_sdk::http::post cannot set — hence the explicit builder.
async fn journal_llm_completion(payload: &str) -> Option<String> {
    let request = http::Request::post(JOURNAL_LLM_URL)
        .header(http::header::CONTENT_TYPE, "application/json")
        .body(Full::new(bytes::Bytes::copy_from_slice(payload.as_bytes())))
        .ok()?;
    let response = spin_sdk::http::send(request).await.ok()?;
    if response.status() != http::StatusCode::OK {
        return None;
    }
    let collected = response.into_body().collect().await.ok()?;
    let body: serde_json::Value = serde_json::from_slice(&collected.to_bytes()).ok()?;
    body["choices"][0]["message"]["content"].as_str().map(String::from)
}

/// GET /api/world/:theme — live snapshot of a headless world.
/// GET /api/world/:theme/stream — spectator feed (?since=<tick>&wait_ms=0..3000).
///
/// Both advance the world lazily on request (zero idle CPU), checkpoint to
/// the KV default store after any advance, and recover from that checkpoint
/// after a restart. Unknown themes / bad params are 400s. KV failures degrade
/// the world to in-memory-only and are reported via `persistence.kv`.
///
/// Concurrency model: wasip2 tasks share one instance, so the registry Mutex
/// is only ever held for synchronous work (never across an await — a blocked
/// lock on this single-threaded executor would deadlock the instance).
/// Registered worlds are never evicted; once the registry is full, further
/// worlds are served transiently (KV load → advance → checkpoint → respond),
/// which keeps the cached path free of mid-request eviction races.
async fn world_route(rest: &str, query: Option<&str>) -> anyhow::Result<WasipResponse> {
    stats::bump(&stats::WORLD);
    let (theme, stream) = match rest.strip_suffix("/stream") {
        Some(t) => (t, true),
        None => (rest, false),
    };
    if !known_theme(theme) {
        return json(400, serde_json::json!({
            "error": format!("unknown theme '{theme}'"),
            "valid_themes": theme_values(),
        }));
    }
    let seed = match query_param(query, "seed") {
        Some(s) => match s.parse::<i32>() {
            Ok(v) => v,
            Err(_) => return json(400, serde_json::json!({"error": "seed must be a 32-bit integer"})),
        },
        None => default_seed(theme),
    };
    let since = if stream {
        query_param(query, "since").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0)
    } else {
        0
    };
    let wait_ms = if stream {
        query_param(query, "wait_ms").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0).min(3000)
    } else {
        0
    };
    let force_journal = !stream
        && matches!(query_param(query, "journal"), Some("1" | "true" | "now"));
    let key = format!("{theme}/{seed}");
    let now_ms = monotonic_now_ms();
    let mut persistence = "ok".to_string();

    // Cached path probe: is this world already registered?
    let cached = {
        let mut reg = WORLDS.lock().unwrap();
        match reg.get_mut(&key) {
            Some(w) => {
                w.last_seen_ms = now_ms;
                true
            }
            None => false,
        }
    };

    if !cached {
        // Transient path: first touch (or registry full). KV is the source
        // of truth; process without holding any lock across awaits. A
        // reload catches the world up on wall-clock downtime (clamped);
        // sub-threshold downtime re-anchors silently — under instance
        // churn every request looks like a "restart", and the world must
        // keep advancing regardless.
        let wall_now = wall_now_ms();
        let mut recovered_ticks = 0u64;
        let mut world = match load_world(&key).await {
            Ok(Some(mut w)) => {
                recovered_ticks = w.recover(now_ms, wall_now);
                w
            }
            Ok(None) => World::new(theme, seed, now_ms, wall_now),
            Err(e) => {
                persistence = format!("error: {e}");
                World::new(theme, seed, now_ms, wall_now)
            }
        };
        // worm#112 journal: first-touch generation rides the transient path
        // too (the world is request-local; no registry lock involved).
        let plan = if stream {
            None
        } else if force_journal {
            world.journal_plan_forced(wall_now)
        } else {
            world.journal_plan(wall_now)
        };
        if let Some((day, facts)) = plan {
            if journal_slot_claim(&key) {
                let entry = generate_journal_entry(&facts, day, wall_now).await;
                if force_journal {
                    world.push_journal_entry_forced(entry);
                } else {
                    world.push_journal_entry(entry);
                }
                journal_slot_release(&key);
            }
        }
        let advanced = recovered_ticks;
        let mut body = if stream {
            world.stream_view(since, advanced, 0, &persistence)
        } else {
            world.snapshot(advanced, &persistence)
        };
        // Checkpoint fresh and advanced worlds alike (also persists the
        // "recovered" event of a reloaded world). A failed save is surfaced
        // honestly (worm#174): the served body's persistence.kv degrades to
        // the error instead of claiming durability.
        if let Ok(cp) = world.to_checkpoint() {
            if let Err(e) = save_world(&key, &cp).await {
                mark_kv_save_failed(&mut body, &e);
            }
        }
        // Register for future requests if there is room.
        let mut reg = WORLDS.lock().unwrap();
        if reg.len() < MAX_WORLDS && !reg.contains_key(&key) {
            world.last_seen_ms = monotonic_now_ms();
            reg.insert(key.clone(), world);
        }
        return json(200, body);
    }

    // Bounded long-poll for spectators: wake every 150 ms, lazily advance on
    // each wake, return as soon as new chronicle events appear (or the
    // wait_ms budget — capped at 3 s server-side — runs out).
    let mut advanced_total = 0u64;
    let mut waited_ms = 0u64;
    if stream && wait_ms > 0 {
        while waited_ms < wait_ms {
            let has_new = {
                let reg = WORLDS.lock().unwrap();
                reg.get(&key).map(|w| w.has_events_since(since)).unwrap_or(false)
            };
            if has_new {
                break;
            }
            spin_sdk::time::sleep(Duration::from_millis(150)).await;
            waited_ms += 150;
            let now = monotonic_now_ms();
            let mut reg = WORLDS.lock().unwrap();
            if let Some(w) = reg.get_mut(&key) {
                advanced_total += w.advance_to(now);
            }
        }
    }

    // Advance first (tight, await-free lock scope) so lazy catch-up produces
    // ledger material BEFORE checking whether a journal entry is due.
    let mut plan: Option<(u64, world_journal::JournalFacts)> = None;
    {
        let mut reg = WORLDS.lock().unwrap();
        let w = reg.get_mut(&key).expect("registered worlds are never evicted");
        advanced_total += w.advance_to(monotonic_now_ms());
        w.wall_ms = wall_now_ms();
        if !stream {
            plan = if force_journal {
                w.journal_plan_forced(w.wall_ms)
            } else {
                w.journal_plan(w.wall_ms)
            };
        }
    }

    // worm#112 NPC World Journal: snapshot route only, at most once per
    // world day (or on explicit `?journal=1`). The bounded inference call
    // runs outside every lock; the entry is pushed under the snapshot lock
    // below so this response already carries its feed row.
    let mut journal_entry: Option<world_journal::JournalEntry> = None;
    if let Some((day, facts)) = plan {
        if journal_slot_claim(&key) {
            journal_entry = Some(generate_journal_entry(&facts, day, wall_now_ms()).await);
            journal_slot_release(&key);
        }
    }

    // Push any new journal entry + build + serialize the checkpoint in one
    // tight, await-free lock scope. The wall anchor is refreshed here so the
    // next request — possibly on a different instance — measures downtime
    // correctly.
    let (mut body, checkpoint) = {
        let mut reg = WORLDS.lock().unwrap();
        let w = reg.get_mut(&key).expect("registered worlds are never evicted");
        advanced_total += w.advance_to(monotonic_now_ms());
        w.wall_ms = wall_now_ms();
        // worm#112: push the day's journal entry when still new (another
        // request/instance may have checkpointed it while the LLM call ran),
        // or always when explicitly requested via `?journal=1`.
        let mut journal_pushed = false;
        if let Some(entry) = journal_entry.take() {
            if force_journal {
                w.push_journal_entry_forced(entry);
                journal_pushed = true;
            } else if w.living.journal.last_day < entry.day {
                w.push_journal_entry(entry);
                journal_pushed = true;
            }
        }
        let body = if stream {
            w.stream_view(since, advanced_total, waited_ms, &persistence)
        } else {
            w.snapshot(advanced_total, &persistence)
        };
        // worm#174: landmark-only changes checkpoint explicitly. Taken
        // unconditionally — a short-circuiting read would stick the flag
        // across requests. (With the tick-driven elapsed design every
        // landmark change also comes with ticks, so this is belt-and-braces
        // keeping the condition honest; a lost flag self-heals because the
        // landmark replays forward from the last persisted state.)
        let landmark_changed = std::mem::take(&mut w.landmark_dirty);
        let checkpoint = if advanced_total > 0 || journal_pushed || landmark_changed {
            Some(w.to_checkpoint()?)
        } else {
            None
        };
        (body, checkpoint)
    };
    // Persist outside the lock. A failed save degrades this world to
    // in-memory-only until the next successful checkpoint — and is surfaced
    // on the response (worm#174), never silently claimed.
    if let Some(cp) = checkpoint {
        if let Err(e) = save_world(&key, &cp).await {
            mark_kv_save_failed(&mut body, &e);
        }
    }
    json(200, body)
}

/// worm#274: POST /api/world/:theme/force — the controlled debug/harness
/// seam. Body: `{"front": "<WEATHER>"}` opens that weather front right now
/// (bypassing the calm window), or `{"event": "next"}` advances the landmark
/// clock to its next visible change. Both mutate the authoritative world and
/// checkpoint it; the response is a fresh snapshot carrying a `forced` marker,
/// so the renderer only ever shows confirmed server facts — progress is never
/// faked client-side. See issue #274.
async fn world_force_route(
    theme: &str,
    query: Option<&str>,
    req: Request,
) -> anyhow::Result<WasipResponse> {
    stats::bump(&stats::WORLD);
    if !known_theme(theme) {
        return json(400, serde_json::json!({
            "error": format!("unknown theme '{theme}'"),
            "valid_themes": theme_values(),
        }));
    }
    let seed = match query_param(query, "seed") {
        Some(s) => match s.parse::<i32>() {
            Ok(v) => v,
            Err(_) => return json(400, serde_json::json!({"error": "seed must be a 32-bit integer"})),
        },
        None => default_seed(theme),
    };
    let body_bytes = read_body(req).await?;
    let v: serde_json::Value = serde_json::from_slice(&body_bytes)?;
    let front_want = v.get("front").and_then(|f| f.as_str()).map(str::to_string);
    let event_want = v.get("event").and_then(|e| e.as_str()).map(str::to_string);
    if front_want.is_some() && event_want.is_some() {
        return json(400, serde_json::json!({"error": "provide either 'front' or 'event', not both"}));
    }
    if front_want.is_none() && event_want.is_none() {
        return json(400, serde_json::json!({"error": "missing action: provide 'front' or 'event'"}));
    }
    if let Some(e) = event_want.as_deref() {
        if e != "next" {
            return json(400, serde_json::json!({
                "error": format!("unsupported event '{e}' (only 'next' is supported)"),
            }));
        }
    }

    let key = format!("{theme}/{seed}");
    let now_ms = monotonic_now_ms();
    let mut persistence = "ok".to_string();

    // Registered path (the common case: the world was served recently). Advance
    // (lazy catch-up) + apply the force + build the snapshot + serialize the
    // checkpoint in one tight, await-free lock scope; the KV save runs after
    // the lock is released.
    let mut forced: Option<String> = None;
    let (mut body, checkpoint, registered) = {
        let mut reg = WORLDS.lock().unwrap();
        match reg.get_mut(&key) {
            None => (serde_json::Value::Null, None, false),
            Some(w) => {
                w.last_seen_ms = now_ms;
                let advanced = w.advance_to(now_ms);
                w.wall_ms = wall_now_ms();
                match apply_force(w, front_want.as_deref(), event_want.is_some()) {
                    Ok(summary) => {
                        forced = Some(summary);
                        let body = w.snapshot(advanced, &persistence);
                        let cp = Some(w.to_checkpoint()?);
                        (body, cp, true)
                    }
                    Err(e) => return json(400, serde_json::json!({"error": e})),
                }
            }
        }
    };

    if !registered {
        // Transient path: first-touch force (KV is the source of truth). Load
        // (or create), catch up on downtime, apply the force, checkpoint, and
        // register for future requests if there is room.
        let wall_now = wall_now_ms();
        let mut world = match load_world(&key).await {
            Ok(Some(mut w)) => {
                w.recover(now_ms, wall_now);
                w
            }
            Ok(None) => World::new(theme, seed, now_ms, wall_now),
            Err(e) => {
                persistence = format!("error: {e}");
                World::new(theme, seed, now_ms, wall_now)
            }
        };
        match apply_force(&mut world, front_want.as_deref(), event_want.is_some()) {
            Ok(summary) => forced = Some(summary),
            Err(e) => return json(400, serde_json::json!({"error": e})),
        }
        body = world.snapshot(0, &persistence);
        let cp = world.to_checkpoint()?;
        if let Err(e) = save_world(&key, &cp).await {
            mark_kv_save_failed(&mut body, &e);
        }
        let mut reg = WORLDS.lock().unwrap();
        if reg.len() < MAX_WORLDS && !reg.contains_key(&key) {
            world.last_seen_ms = monotonic_now_ms();
            reg.insert(key.clone(), world);
        }
    } else if let Some(cp) = checkpoint {
        if let Err(e) = save_world(&key, &cp).await {
            mark_kv_save_failed(&mut body, &e);
        }
    }

    if let Some(obj) = body.as_object_mut() {
        obj.insert("forced".into(), serde_json::json!(forced));
    }
    json(200, body)
}

/// Apply a worm#274 force action to a world and return a short summary of what
/// was forced. `front` opens that weather; `next_event` advances the landmark
/// to its next visible change. Exactly one should be set (the route validates).
fn apply_force(w: &mut World, front: Option<&str>, next_event: bool) -> Result<String, String> {
    if let Some(weather) = front {
        let f = w.force_front(weather)?;
        return Ok(format!(
            "front {weather} opened (director clock {}..{})",
            f.starts_at, f.ends_at
        ));
    }
    if next_event {
        return match w.force_next_landmark_event() {
            Some(change) => Ok(format!("landmark event {} landed", change.id)),
            None => Err("landmark could not advance (no landmark for this theme?)".to_string()),
        };
    }
    Err("no action provided".to_string())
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

/// Parse the sensors array into the v2 12-dim contract — exactly 12 entries,
/// no shim. Per Dusk's decision on issue #64 the legacy 8-dim v1 callers are
/// dropped, not shimmed: anything else is a 400 naming the expected length.
fn parse_sensors(v: &serde_json::Value) -> anyhow::Result<[f32; 12]> {
    let arr = v.get("sensors").and_then(|s| s.as_array()).ok_or_else(|| anyhow::anyhow!("missing sensors array"))?;
    let mut nums = Vec::with_capacity(arr.len());
    for (i, item) in arr.iter().enumerate() {
        nums.push(item.as_f64().ok_or_else(|| anyhow::anyhow!("sensor {} not a number", i))? as f32);
    }
    if nums.len() != 12 {
        anyhow::bail!("sensors must have 12 (v2) entries, got {}", nums.len());
    }
    let mut out = [0.0f32; 12];
    out.copy_from_slice(&nums);
    Ok(out)
}

fn with_banner(page: &str) -> String {
    let banner = r#"<div style="position:fixed;bottom:8px;right:8px;background:#0f172a;color:#22d3ee;border:1px solid #22d3ee;border-radius:8px;padding:4px 10px;font:12px ui-monospace,monospace;z-index:99"><a style="color:#4ade80" href="./api">server brains API</a></div>"#;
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
