//! Server API client — the Rust renderer never runs brains locally.
//! Every decision comes from the Spin component:
//!   POST /api/step     {sensors:[8]}    -> {action,label,probs}
//!   POST /api/director {text}           -> {speed,theme,walls,obstacles,food}
//!
//! JSON handling lives in the serde-free [`crate::json`] mini-parser (bundle
//! size + host-testable), same philosophy as the regex-free cue matcher.

use js_sys::JsString;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use web_sys::{Headers, Request, RequestInit};

use crate::json::{json_escape, parse_json, Json};

#[wasm_bindgen]
extern "C" {
    /// Global `fetch()` (not wrapped by web-sys).
    #[wasm_bindgen(js_name = fetch, catch)]
    fn fetch_impl(input: &Request) -> Result<js_sys::Promise, JsValue>;
}

/// One tick's decision from the server-side autopilot MLP.
#[derive(Debug)]
pub struct StepResponse {
    pub action: usize,
    pub label: String,
    pub probs: [f32; 3],
}

/// World patch from the server-side director MLP. Every field is optional so
/// a partial/failed response still applies cleanly.
#[derive(Debug, Default)]
pub struct DirectorPatch {
    pub speed: Option<String>,
    pub theme: Option<String>,
    pub walls: Option<String>,
    pub obstacles: Option<String>,
    pub food: Option<String>,
    /// Cosmetic catalog axes (older servers simply omit them).
    pub atmosphere: Option<String>,
    pub scene: Option<String>,
    pub clouds: Option<String>,
    pub time: Option<String>,
}

/// POST /api/step with the 8-float sensor vector.
pub async fn post_step(sensors: [f32; 8]) -> Result<StepResponse, String> {
    let mut body = String::from("{\"sensors\":[");
    for (i, s) in sensors.iter().enumerate() {
        if i > 0 {
            body.push(',');
        }
        // Plain decimal formatting; the server parses f64 then narrows to f32.
        body.push_str(&format_float(*s));
    }
    body.push_str("]}");

    let text = post_json("./api/step", &body).await?;
    let v = parse_json(&text).map_err(|e| format!("bad /api/step JSON: {e}"))?;
    let action = v
        .get("action")
        .and_then(Json::as_u64)
        .ok_or_else(|| "missing action".to_string())? as usize;
    let label = v
        .get("label")
        .and_then(Json::as_str)
        .unwrap_or("")
        .to_string();
    let probs_arr = v
        .get("probs")
        .and_then(Json::as_arr)
        .ok_or_else(|| "missing probs".to_string())?;
    if probs_arr.len() != 3 {
        return Err("probs must have 3 entries".to_string());
    }
    let mut probs = [0.0f32; 3];
    for (i, p) in probs_arr.iter().enumerate() {
        probs[i] = p.as_num().ok_or("probs not numeric")? as f32;
    }
    Ok(StepResponse {
        action: action.min(2),
        label,
        probs,
    })
}

/// POST /api/director with free text; returns the world patch.
pub async fn post_director(text: &str) -> Result<DirectorPatch, String> {
    let body = format!("{{\"text\":\"{}\"}}", json_escape(text));
    let out = post_json("./api/director", &body).await?;
    let v = parse_json(&out).map_err(|e| format!("bad /api/director JSON: {e}"))?;
    Ok(DirectorPatch {
        speed: opt_str(&v, "speed"),
        theme: opt_str(&v, "theme"),
        walls: opt_str(&v, "walls"),
        obstacles: opt_str(&v, "obstacles"),
        food: opt_str(&v, "food"),
        atmosphere: opt_str(&v, "atmosphere"),
        scene: opt_str(&v, "scene"),
        clouds: opt_str(&v, "clouds"),
        time: opt_str(&v, "time"),
    })
}

fn opt_str(v: &Json, key: &str) -> Option<String> {
    v.get(key).and_then(Json::as_str).map(str::to_string)
}

async fn post_json(path: &str, body: &str) -> Result<String, String> {
    let init = RequestInit::new();
    init.set_method("POST");
    init.set_body(&JsValue::from_str(body));
    let headers = Headers::new().map_err(|e| format!("headers: {e:?}"))?;
    headers
        .set("content-type", "application/json")
        .map_err(|e| format!("headers: {e:?}"))?;
    init.set_headers(&headers.into());

    let request = Request::new_with_str_and_init(path, &init)
        .map_err(|e| format!("request build failed: {e:?}"))?;

    let promise = fetch_impl(&request).map_err(|e| format!("fetch failed: {e:?}"))?;
    let response = JsFuture::from(promise)
        .await
        .map_err(|e| format!("network error: {e:?}"))?;
    let response = web_sys::Response::from(response);

    if !response.ok() {
        return Err(format!("HTTP {} from {path}", response.status()));
    }
    let text_promise = response
        .text()
        .map_err(|e| format!("read body failed: {e:?}"))?;
    let value = JsFuture::from(text_promise)
        .await
        .map_err(|e| format!("read body failed: {e:?}"))?;
    let js_str: JsString = value
        .dyn_into()
        .map_err(|_| "response body is not text".to_string())?;
    Ok(js_str.into())
}

/// Compact float formatting without pulling in a formatter crate:
/// f32 → shortest string that round-trips (Rust's Display for f32 already
/// does this), exponent forms included (both sides parse them fine).
fn format_float(v: f32) -> String {
    format!("{v}")
}

#[cfg(test)]
mod tests {
    use super::format_float;

    #[test]
    fn floats_format_sensibly() {
        assert_eq!(format_float(0.0), "0");
        assert_eq!(format_float(1.0), "1");
        assert_eq!(format_float(0.5), "0.5");
    }
}