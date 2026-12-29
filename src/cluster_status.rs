use http_body_util::BodyExt;
use serde_json::{json, Value};

pub const PROMETHEUS_BASE: &str = "http://prometheus-prometheus.prometheus.svc.cluster.local:9090";
pub const ALERTMANAGER_ALERTS_URL: &str =
    "http://prometheus-alertmanager.prometheus.svc.cluster.local:9093/api/v2/alerts";

const RESTART_QUERY: &str = "increase(kube_pod_container_status_restarts_total[5m]) > 0 or kube_pod_container_status_waiting_reason{reason=\"CrashLoopBackOff\"} == 1";
const OOM_QUERY: &str =
    "kube_pod_container_status_last_terminated_reason{reason=\"OOMKilled\"} == 1";
const ERROR_QUERY: &str = "sum by (model_name, engine) (rate(radiance:http_responses_total{class=\"5xx\"}[5m])) > 0.01 or sum by (model_name, engine) (rate(vllm:request_success_total{finished_reason=\"error\"}[5m])) > 0.01 or sum by (service) (rate(http_requests_total{status=~\"5..\"}[5m])) > 0.01";

pub fn empty_status() -> Value {
    json!({
        "ok": true,
        "alertmanager": [],
        "pod_crash": [],
        "oom": [],
        "sustained_errors": [],
        "errors": [],
    })
}

pub fn record_error(status: &mut Value, source: &str, error: &str) {
    status["ok"] = json!(false);
    status["errors"]
        .as_array_mut()
        .unwrap()
        .push(json!(format!("{source}: {error}")));
}

fn number_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => "0".to_string(),
    }
}

fn identity(labels: &Value) -> String {
    let namespace = labels
        .get("namespace")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let pod = labels
        .get("pod")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let container = labels
        .get("container")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    format!("{namespace}/{pod}/{container}")
}

/// Parse a Prometheus instant/vector response into one fault payload array.
pub fn parse_prometheus(body: &str, signal: &str) -> anyhow::Result<Vec<Value>> {
    let value: Value = serde_json::from_str(body)?;
    let results = value
        .pointer("/data/result")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Prometheus response has no result array"))?;
    let mut faults = Vec::new();
    for result in results {
        let labels = result.get("metric").cloned().unwrap_or_else(|| json!({}));
        let raw = result
            .get("value")
            .and_then(Value::as_array)
            .and_then(|pair| pair.get(1))
            .or_else(|| {
                result
                    .get("value")
                    .filter(|v| v.is_string() || v.is_number())
            });
        let number = number_text(raw);
        let (key, detail) = match signal {
            "pod_crash" => {
                let id = identity(&labels);
                (
                    format!("pod:{id}"),
                    format!("{id} restarted {number} times"),
                )
            }
            "oom" => {
                let id = identity(&labels);
                (format!("oom:{id}"), format!("{id} OOMKilled"))
            }
            "sustained_errors" => {
                let service = labels
                    .get("service")
                    .and_then(Value::as_str)
                    .or_else(|| labels.get("job").and_then(Value::as_str))
                    .or_else(|| labels.get("model_name").and_then(Value::as_str))
                    .or_else(|| labels.get("engine").and_then(Value::as_str))
                    .unwrap_or("inference");
                (
                    format!("errors:{service}"),
                    format!("{service}: {number} errors/s"),
                )
            }
            _ => return Err(anyhow::anyhow!("unknown cluster fault signal: {signal}")),
        };
        faults.push(json!({
            "signal": signal,
            "key": key,
            "detail": detail,
            "namespace": labels.get("namespace"),
            "pod": labels.get("pod"),
            "container": labels.get("container"),
            "service": labels.get("service"),
            "rate": number.parse::<f64>().unwrap_or(0.0),
        }));
    }
    Ok(faults)
}

/// Parse Alertmanager v1/v2 responses and retain active/firing alerts.
pub fn parse_alertmanager(body: &str) -> anyhow::Result<Vec<Value>> {
    let value: Value = serde_json::from_str(body)?;
    let alerts = value
        .as_array()
        .or_else(|| value.get("data").and_then(Value::as_array))
        .ok_or_else(|| anyhow::anyhow!("Alertmanager response has no alerts array"))?;
    let mut faults = Vec::new();
    for alert in alerts {
        let state = alert
            .pointer("/status/state")
            .and_then(Value::as_str)
            .or_else(|| alert.get("status").and_then(Value::as_str))
            .unwrap_or("");
        if !matches!(state, "firing" | "active") {
            continue;
        }
        let labels = alert.get("labels").cloned().unwrap_or_else(|| json!({}));
        let annotations = alert
            .get("annotations")
            .cloned()
            .unwrap_or_else(|| json!({}));
        let name = labels
            .get("alertname")
            .and_then(Value::as_str)
            .or_else(|| labels.get("alert").and_then(Value::as_str))
            .unwrap_or("Alertmanager alert");
        let summary = annotations
            .get("summary")
            .and_then(Value::as_str)
            .or_else(|| annotations.get("description").and_then(Value::as_str))
            .unwrap_or("firing");
        faults.push(json!({
            "signal": "alertmanager",
            "key": format!("alert:{name}"),
            "name": name,
            "summary": summary,
            "detail": format!("{name}: {summary}"),
        }));
    }
    Ok(faults)
}

fn encode_query(query: &str) -> String {
    let mut encoded = String::new();
    for byte in query.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

pub fn prometheus_query_url(query: &str) -> String {
    format!(
        "{PROMETHEUS_BASE}/api/v1/query?query={}",
        encode_query(query)
    )
}

async fn fetch_body(url: &str) -> anyhow::Result<String> {
    let response = spin_sdk::http::get(url).await?;
    if !response.status().is_success() {
        anyhow::bail!("upstream HTTP {}", response.status());
    }
    let collected = response.into_body().collect().await?;
    Ok(String::from_utf8_lossy(&collected.to_bytes()).into_owned())
}

/// Fetch all cluster producers independently; one failed upstream never hides
/// healthy fault data from the others.
pub async fn cluster_status() -> Value {
    let mut status = empty_status();
    match fetch_body(ALERTMANAGER_ALERTS_URL).await {
        Ok(body) => match parse_alertmanager(&body) {
            Ok(faults) => status["alertmanager"] = json!(faults),
            Err(error) => record_error(&mut status, "alertmanager", &error.to_string()),
        },
        Err(error) => record_error(&mut status, "alertmanager", &error.to_string()),
    }
    for (signal, query) in [
        ("pod_crash", RESTART_QUERY),
        ("oom", OOM_QUERY),
        ("sustained_errors", ERROR_QUERY),
    ] {
        let url = prometheus_query_url(query);
        match fetch_body(&url).await {
            Ok(body) => match parse_prometheus(&body, signal) {
                Ok(faults) => status[signal] = json!(faults),
                Err(error) => record_error(&mut status, signal, &error.to_string()),
            },
            Err(error) => record_error(&mut status, signal, &error.to_string()),
        }
    }
    status
}
