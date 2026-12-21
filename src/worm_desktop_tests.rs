//! Route-level tests for the worm-desktop binary (worm#347). Native
//! only; run with: cargo test --features desktop --bin worm-desktop

use super::*;

fn app() -> Desktop {
    Desktop::new()
}

fn get(a: &Desktop, path: &str, query: Option<&str>) -> (u16, String) {
    let (status, _, body) = a.route("GET", path, query, b"");
    (status, body)
}

fn post(a: &Desktop, path: &str, body: &[u8]) -> (u16, String) {
    let (status, _, out) = a.route("POST", path, None, body);
    (status, out)
}

#[test]
fn ui_page_keeps_wasm_download_and_adds_native_download() {
    // worm#347 non-goal: the .wasm download stays intact …
    let (status, ctype, body) = app().route("GET", "/", None, b"");
    assert_eq!(status, 200);
    assert!(ctype.starts_with("text/html"));
    assert!(body.contains("btn-download\""));
    assert!(body.contains("Download .wasm"));
    // … and the OS-native app download + picker are served too.
    assert!(body.contains("btn-download-app"));
    assert!(body.contains("download-os"));
    assert!(body.contains("Download App"));
}

#[test]
fn bundle_and_api_page_serve() {
    let a = app();
    let (s, ctype, body) = a.route("GET", "/dist/bundle.js", None, b"");
    assert_eq!(s, 200);
    assert!(ctype.starts_with("text/javascript"));
    assert!(!body.is_empty());
    let (s2, _, body2) = a.route("GET", "/api", None, b"");
    assert_eq!(s2, 200);
    assert!(body2.contains("Worm Lab"));
    let (s3, _, body3) = a.route("GET", "/healthz", None, b"");
    assert_eq!(s3, 200);
    assert!(body3.contains("\"ok\""));
}

#[test]
fn meta_reports_desktop_kind_and_nine_heads() {
    let (s, body) = get(&app(), "/api/meta", None);
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["app"], "worm-desktop");
    assert_eq!(v["brains"]["director"]["heads"].as_array().unwrap().len(), 9);
}

#[test]
fn selftest_passes_every_curated_prompt_and_sensor_probe() {
    let (s, body) = get(&app(), "/api/selftest", None);
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["prompts"]["passed"], v["prompts"]["total"]);
    assert_eq!(v["sensors"]["passed"], v["sensors"]["total"]);
    assert!(v["prompts"]["total"].as_u64().unwrap() >= 16);
}

#[test]
fn step_enforces_the_12_dim_v2_contract() {
    let a = app();
    let (s, body) = post(&a, "/api/step", br#"{"sensors":[0,0,0,0,0,0,1,0,0,0,0,1]}"#);
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(v["action"].as_u64().unwrap() <= 2);
    assert!(v["label"].is_string());
    // 11 sensors -> 400 naming the expected length (no v1 shim, #64).
    let (s2, body2) = post(&a, "/api/step", br#"{"sensors":[0,0,0,0,0,0,1,0,0,0,1]}"#);
    assert_eq!(s2, 400);
    assert!(body2.contains("12"));
    // missing array -> 400
    assert_eq!(a.route("POST", "/api/step", None, b"{}").0, 400);
}

#[test]
fn director_returns_all_nine_heads_and_bounds_compare() {
    let a = app();
    let (s, body) = post(&a, "/api/director", br#"{"text":"volcano lava maze with solid walls and turbo speed"}"#);
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    for (name, _) in api::HEADS {
        assert!(v.get(name).is_some(), "missing head {name}");
    }
    // compare: bounded at 8, echoes text
    let texts: Vec<String> = (0..9).map(|i| format!("slow zen garden {i}")).collect();
    let payload = serde_json::json!({"texts": texts});
    assert_eq!(a.route("POST", "/api/director/compare", None, payload.to_string().as_bytes()).0, 400);
    let (s2, body2) = post(
        &a,
        "/api/director/compare",
        br#"{"texts":["slow zen garden","turbo cyberpunk feast"]}"#,
    );
    assert_eq!(s2, 200);
    let arr: serde_json::Value = serde_json::from_str(&body2).unwrap();
    assert_eq!(arr.as_array().unwrap().len(), 2);
    assert_eq!(arr[0]["text"], "slow zen garden");
}

#[test]
fn prompt_board_roundtrips() {
    let a = app();
    let (s, body) = post(&a, "/api/prompt", br#"{"text":"matrix hacker terminal with food frenzy"}"#);
    assert_eq!(s, 201);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["saved"], true);
    let (s2, body2) = get(&a, "/api/prompt", None);
    assert_eq!(s2, 200);
    let v2: serde_json::Value = serde_json::from_str(&body2).unwrap();
    assert_eq!(v2["entries"].as_array().unwrap().len(), 1);
    assert_eq!(v2["entries"][0]["text"], "matrix hacker terminal with food frenzy");
}

#[test]
fn world_snapshot_stream_and_validation() {
    let a = app();
    // first touch (transient path)
    let (s, body) = get(&a, "/api/world/CYBER", None);
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["theme"], "CYBER");
    assert_eq!(v["persistence"]["kv"], PERSISTENCE);
    // registered path (second call)
    assert_eq!(get(&a, "/api/world/CYBER", None).0, 200);
    // stream view (wait_ms=0 -> no long-poll)
    let (s2, body2) = get(&a, "/api/world/CYBER/stream", Some("wait_ms=0"));
    assert_eq!(s2, 200);
    let v2: serde_json::Value = serde_json::from_str(&body2).unwrap();
    assert_eq!(v2["theme"], "CYBER");
    // unknown theme + bad seed
    let (s3, body3) = get(&a, "/api/world/NOPE", None);
    assert_eq!(s3, 400);
    assert!(body3.contains("valid_themes"));
    assert_eq!(get(&a, "/api/world/CYBER", Some("seed=abc")).0, 400);
}

#[test]
fn world_journal_falls_back_to_template_on_desktop() {
    let a = app();
    let (s, body) = get(&a, "/api/world/CYBER", Some("journal=1"));
    assert_eq!(s, 200);
    // The desktop build never claims an LLM source it cannot reach.
    assert!(body.contains("\"source\":\"template\""), "journal entry should be template-sourced: {}", &body[..body.len().min(400)]);
}

#[test]
fn world_force_route_applies_and_validates() {
    let a = app();
    // warm the world (registered path)
    let _ = get(&a, "/api/world/CYBER", None);
    let (s, body) = post(&a, "/api/world/CYBER/force", br#"{"front":"STORM"}"#);
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(v["forced"].is_string(), "forced summary expected: {body}");
    // validation: both / neither / bogus event / unknown weather
    assert_eq!(a.route("POST", "/api/world/CYBER/force", None, br#"{"front":"STORM","event":"next"}"#).0, 400);
    assert_eq!(a.route("POST", "/api/world/CYBER/force", None, b"{}").0, 400);
    assert_eq!(a.route("POST", "/api/world/CYBER/force", None, br#"{"event":"bogus"}"#).0, 400);
    let (s2, body2) = post(&a, "/api/world/CYBER/force", br#"{"front":"NOT_A_WEATHER"}"#);
    assert_eq!(s2, 400);
    assert!(body2.contains("unknown front weather"));
    // transient path (fresh app, no warm-up)
    let b = app();
    let (s3, body3) = post(&b, "/api/world/GARDEN/force", br#"{"front":"RAIN"}"#);
    assert_eq!(s3, 200);
    let v3: serde_json::Value = serde_json::from_str(&body3).unwrap();
    assert!(v3["forced"].is_string());
}

#[test]
fn llm_status_reports_honest_down_state() {
    let (s, body) = get(&app(), "/llm-status", Some("engine=halogen"));
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["ok"], false);
    assert_eq!(v["engine"], "halogen");
    assert_eq!(v["sources"]["halogen"]["ok"], false);
    assert_eq!(v["sources"]["vllm"]["ok"], false);
}

#[test]
fn stats_counters_and_404() {
    let a = app();
    let _ = get(&a, "/api/stats", None);
    let (s, body) = get(&a, "/api/stats", None);
    assert_eq!(s, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(v["total"].as_u64().unwrap() >= 2);
    let (s2, body2) = get(&a, "/nope", None);
    assert_eq!(s2, 404);
    assert!(body2.contains("not found"));
}

#[test]
fn http_parsing_finds_headers_and_query() {
    assert_eq!(find_subslice(b"GET / HTTP/1.1\r\n\r\nbody", b"\r\n\r\n"), Some(14));
    assert_eq!(find_subslice(b"no terminator here", b"\r\n\r\n"), None);
}
