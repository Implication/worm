//! worm-desktop (worm#347): the OS-native downloadable build of WASI Worm
//! Lab. Serves the same UI bundle and runs the same Rust brains (world_sim /
//! brains / landmark — linked from the worm-lab-spin rlib, zero logic
//! duplication) over a loopback HTTP server on 127.0.0.1, then opens the
//! user's default browser.
//!
//! The HTTP layer is hand-rolled on `std::net` on purpose: no async runtime,
//! no C-toolchain-dependent crates, so the binary cross-compiles for every
//! release target with plain rustup toolchains (see
//! .github/workflows/release-desktop.yaml).
//!
//! Honest differences from the Spin component (single-process desktop toy):
//! - worlds live in memory only (no Spin KV; snapshots report
//!   `persistence.kv = "memory"`),
//! - the NPC World Journal uses the pure template fallback — the LLM
//!   upstream is Dusk-local (tailnet) and unreachable from a user machine,
//! - `/llm-status` reports `ok: false` in the same wire shape (no upstream
//!   to proxy), which the client's LLM lane already handles as "down".
//!
//! Build: `cargo build --release --features desktop` (after
//! `npm --prefix ui run build` — the bundle is embedded at compile time).
//! Run:   `worm-desktop [--no-browser] [--port N]`

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use worm_lab_spin::api;
use worm_lab_spin::autopilot_selftest;
use worm_lab_spin::brains;
use worm_lab_spin::world_journal;
use worm_lab_spin::world_sim::World;

/// What desktop world snapshots report for persistence: no KV here, worlds
/// live in this process only (see module docs).
const PERSISTENCE: &str = "memory";
/// Header-read cap (bytes) — a browser never needs more; guards against a
/// malformed peer pinning memory.
const MAX_HEADERS: usize = 64 * 1024;
/// Request-body cap (bytes) — the largest legitimate body is a compare
/// prompt list; this is generous headroom, not a real limit.
const MAX_BODY: usize = 1024 * 1024;

// ---------------------------------------------------------------------------
// Application state + routing
// ---------------------------------------------------------------------------

/// One desktop app instance: the in-memory world registry plus the process
/// clocks the lazy-tick simulation anchors on.
struct Desktop {
    worlds: Mutex<HashMap<String, World>>,
    started: Instant,
}

impl Desktop {
    fn new() -> Self {
        Desktop { worlds: Mutex::new(HashMap::new()), started: Instant::now() }
    }

    /// Monotonic clock (ms) — process-local, like the Spin build's WASI
    /// monotonic clock; anchors are only meaningful within a process.
    fn monotonic_now_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// Wall clock (epoch ms) — stable across the process lifetime, used for
    /// journal cooldowns exactly like the Spin build.
    fn wall_now_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0)
    }

    /// Route one request. Pure of sockets: unit-testable end to end.
    /// Mirrors the Spin component's route table (same wire contract), minus
    /// the Spin-only upstreams documented at the top of this file.
    fn route(&self, method: &str, path: &str, query: Option<&str>, body: &[u8]) -> (u16, &'static str, String) {
        api::stats::bump(&api::stats::TOTAL);
        // Headless worlds (worm#65): /api/world/:theme[/stream] — prefix-routed
        if let Some(rest) = path.strip_prefix("/api/world/") {
            match method {
                "GET" => return self.world_snapshot_route(rest, query),
                "POST" => {
                    if let Some(theme) = rest.strip_suffix("/force") {
                        return self.world_force_route(theme, query, body);
                    }
                }
                _ => {}
            }
        }
        match (method, path) {
            ("GET", "/") | ("GET", "/index.html") => {
                api::stats::bump(&api::stats::HTML);
                html(&api::with_banner(api::UI))
            }
            ("GET", "/healthz") => json(200, serde_json::json!({"status": "ok", "app": "worm-desktop"})),
            ("GET", "/llm-status") => {
                // worm#347: the inference upstreams are Dusk-local (tailnet);
                // a user machine has none. Same wire shape, ok:false — the
                // client's LLM lane treats that as "down" and idles.
                let engine = api::engine_of(query);
                serde_json::json!({
                    "ok": false,
                    "workers": 0.0,
                    "deferred": 0.0,
                    "kv_waiting": 0.0,
                    "busy_for": 0.0,
                    "engine_up": 0.0,
                    "engine": engine,
                    "sources": {"halogen": {"ok": false}, "vllm": {"ok": false}},
                    "note": "desktop build: inference upstreams are Dusk-local and not proxied"
                })
                .pipe_json(200)
            }
            ("GET", "/api") => {
                api::stats::bump(&api::stats::HTML);
                html(api::API_PAGE)
            }
            ("GET", "/api/meta") => {
                api::stats::bump(&api::stats::META);
                json(200, serde_json::json!({
                    "app": "worm-desktop",
                    "kind": "native desktop build (same Rust brains as the Spin component)",
                    "brains": {
                        "autopilot": {"in": 12, "hidden": 16, "out": 3, "actions": ["straight", "left", "right"]},
                        "director": {"in": 128, "hidden": 32, "logits": 68,
                            "heads": api::HEADS.iter().map(|(n, v)| serde_json::json!({"head": n, "values": v})).collect::<Vec<_>>()}
                    },
                    "endpoints": [
                        "GET /            game UI — theme-driven voxel client",
                        "GET /healthz     liveness",
                        "GET /llm-status  inference activity — ok:false on desktop (no upstream)",
                        "GET /api         this page",
                        "GET /api/meta    model card",
                        "POST /api/step   {sensors:[12]} -> {action,label,probs} (12-dim v2 contract)",
                        "POST /api/director {text} -> {speed,theme,walls,obstacles,food,atmosphere,scene,clouds,time}",
                        "POST /api/director/compare {texts:[..]} -> [patches]",
                        "GET /api/selftest  curated-prompt + sensor parity check",
                        "GET /api/stats   in-process request counters",
                        "GET /api/world/:theme        headless world snapshot — ?seed=N (in-memory, no KV)",
                        "GET /api/world/:theme/stream spectator feed — ?since=<tick>&wait_ms=0..3000 (bounded long-poll)",
                        "POST /api/world/:theme/force  debug seam — {front:\"<WEATHER>\"} or {event:\"next\"} (?seed=N)",
                        "POST /api/prompt  {text} -> append to prompt board",
                        "GET /api/prompt   last 10 prompt-board entries"
                    ],
                    "provenance": "autopilot trained by train/build_autopilot_brain.py (worm#64); director trained by train/build_worm_brains.py on the world-catalog vocabulary — identical weights to the Spin component"
                }))
            }
            ("POST", "/api/step") => {
                api::stats::bump(&api::stats::STEP);
                let v = match parse_json(body) {
                    Some(v) => v,
                    None => return bad_request("invalid JSON body"),
                };
                let sensors = match api::parse_sensors(&v) {
                    Ok(s) => s,
                    Err(e) => return bad_request(&e.to_string()),
                };
                let (action, probs) = brains::step(&sensors);
                let label = ["straight", "left", "right"][action];
                json(200, serde_json::json!({"action": action, "label": label, "probs": probs}))
            }
            ("POST", "/api/director") => {
                api::stats::bump(&api::stats::DIRECTOR);
                let v = match parse_json(body) {
                    Some(v) => v,
                    None => return bad_request("invalid JSON body"),
                };
                let text = v.get("text").and_then(|t| t.as_str()).unwrap_or("");
                json(200, api::director_patch(text))
            }
            ("POST", "/api/director/compare") => {
                api::stats::bump(&api::stats::COMPARE);
                let v = match parse_json(body) {
                    Some(v) => v,
                    None => return bad_request("invalid JSON body"),
                };
                let texts = match v.get("texts").and_then(|t| t.as_array()) {
                    Some(t) => t,
                    None => return bad_request("missing texts array"),
                };
                if texts.len() > 8 {
                    return bad_request("compare accepts at most 8 texts");
                }
                let mut out = Vec::new();
                for t in texts {
                    let text = t.as_str().unwrap_or("");
                    let mut p = api::director_patch(text);
                    if let Some(obj) = p.as_object_mut() {
                        obj.insert("text".into(), serde_json::json!(text));
                    }
                    out.push(p);
                }
                json(200, serde_json::Value::Array(out))
            }
            ("POST", "/api/prompt") => {
                api::stats::bump(&api::stats::PROMPT_SAVE);
                let v = match parse_json(body) {
                    Some(v) => v,
                    None => return bad_request("invalid JSON body"),
                };
                let text = match v.get("text").and_then(|t| t.as_str()) {
                    Some(t) => t,
                    None => return bad_request("missing text"),
                };
                let mut patch = api::director_patch(text);
                if let Some(obj) = patch.as_object_mut() {
                    obj.insert("text".into(), serde_json::json!(text));
                }
                let mut board = api::PROMPTS.lock().unwrap();
                board.push(serde_json::to_string(&patch).unwrap_or_default());
                if board.len() > 10 {
                    board.remove(0);
                }
                json(201, serde_json::json!({"saved": true, "board_size": board.len()}))
            }
            ("GET", "/api/prompt") => {
                api::stats::bump(&api::stats::PROMPT_GET);
                let board = api::PROMPTS.lock().unwrap();
                let entries: Vec<serde_json::Value> = board.iter().filter_map(|s| serde_json::from_str(s).ok()).collect();
                json(200, serde_json::json!({"entries": entries}))
            }
            ("GET", "/api/selftest") => {
                api::stats::bump(&api::stats::SELFTEST);
                let mut prompts_ok = 0usize;
                let mut details = Vec::new();
                for (text, want) in api::CURATED {
                    let got = brains::director(text);
                    // v1 prompts label the original 5 axes (prefix); v3 prompts
                    // carry full 9-axis expectations. Compare exactly
                    // want.len() heads (same as the Spin component).
                    let ok = &got[..want.len()] == want;
                    prompts_ok += ok as usize;
                    details.push(serde_json::json!({"text": text, "want": want, "got": got, "ok": ok}));
                }
                // worm#64 autopilot battery: 12-dim v2 invariant probes.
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
                    "prompts": {"passed": prompts_ok, "total": api::CURATED.len()},
                    "sensors": {"passed": sensors_ok, "total": sensors_total},
                    "prompt_details": details,
                    "sensor_details": sdetails
                }))
            }
            ("GET", "/api/stats") => {
                api::stats::bump(&api::stats::STATS);
                json(200, serde_json::json!({
                    "total": api::stats::TOTAL.load(std::sync::atomic::Ordering::Relaxed),
                    "html": api::stats::HTML.load(std::sync::atomic::Ordering::Relaxed),
                    "step": api::stats::STEP.load(std::sync::atomic::Ordering::Relaxed),
                    "director": api::stats::DIRECTOR.load(std::sync::atomic::Ordering::Relaxed),
                    "compare": api::stats::COMPARE.load(std::sync::atomic::Ordering::Relaxed),
                    "prompt_save": api::stats::PROMPT_SAVE.load(std::sync::atomic::Ordering::Relaxed),
                    "prompt_get": api::stats::PROMPT_GET.load(std::sync::atomic::Ordering::Relaxed),
                    "meta": api::stats::META.load(std::sync::atomic::Ordering::Relaxed),
                    "selftest": api::stats::SELFTEST.load(std::sync::atomic::Ordering::Relaxed),
                    "stats": api::stats::STATS.load(std::sync::atomic::Ordering::Relaxed),
                    "world": api::stats::WORLD.load(std::sync::atomic::Ordering::Relaxed),
                    "other": api::stats::OTHER.load(std::sync::atomic::Ordering::Relaxed),
                    "prompt_board": api::PROMPTS.lock().unwrap().len()
                }))
            }
            // Bundled client (esbuild output, embedded at compile time).
            ("GET", "/dist/bundle.js") => {
                api::stats::bump(&api::stats::OTHER);
                (200, "text/javascript; charset=utf-8", api::UI_BUNDLE.to_string())
            }
            _ => {
                api::stats::bump(&api::stats::OTHER);
                json(404, serde_json::json!({"error": "not found", "path": path}))
            }
        }
    }

    /// GET /api/world/:theme — live snapshot of a headless world. Mirrors the
    /// Spin route's orchestration (cache probe → transient create → bounded
    /// long-poll → lazy advance → journal → snapshot) minus KV persistence
    /// and the LLM journal upstream.
    fn world_snapshot_route(&self, rest: &str, query: Option<&str>) -> (u16, &'static str, String) {
        api::stats::bump(&api::stats::WORLD);
        let (theme, stream) = match rest.strip_suffix("/stream") {
            Some(t) => (t, true),
            None => (rest, false),
        };
        if !api::known_theme(theme) {
            return json(400, serde_json::json!({
                "error": format!("unknown theme '{theme}'"),
                "valid_themes": api::theme_values(),
            }));
        }
        let seed = match api::query_param(query, "seed") {
            Some(s) => match s.parse::<i32>() {
                Ok(v) => v,
                Err(_) => return bad_request("seed must be a 32-bit integer"),
            },
            None => api::default_seed(theme),
        };
        let since = if stream {
            api::query_param(query, "since").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0)
        } else {
            0
        };
        let wait_ms = if stream {
            api::query_param(query, "wait_ms").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0).min(3000)
        } else {
            0
        };
        let force_journal = !stream && matches!(api::query_param(query, "journal"), Some("1" | "true" | "now"));
        let key = format!("{theme}/{seed}");
        let now_ms = self.monotonic_now_ms();

        // Cached path probe: is this world already registered?
        let cached = {
            let mut reg = self.worlds.lock().unwrap();
            match reg.get_mut(&key) {
                Some(w) => {
                    w.last_seen_ms = now_ms;
                    true
                }
                None => false,
            }
        };

        if !cached {
            // Transient path: first touch. No KV here — a fresh process starts
            // a fresh world (the Spin build recovers checkpoints; the desktop
            // process lifetime IS the world lifetime).
            let wall_now = self.wall_now_ms();
            let mut world = World::new(theme, seed, now_ms, wall_now);
            // worm#112 journal: template fallback only (no LLM upstream — see
            // module docs). First-touch generation rides this path too.
            let plan = if stream {
                None
            } else if force_journal {
                world.journal_plan_forced(wall_now)
            } else {
                world.journal_plan(wall_now)
            };
            if let Some((day, facts)) = plan {
                let entry = template_journal_entry(&facts, day, wall_now);
                if force_journal {
                    world.push_journal_entry_forced(entry);
                } else {
                    world.push_journal_entry(entry);
                }
            }
            let body = if stream {
                world.stream_view(since, 0, 0, PERSISTENCE)
            } else {
                world.snapshot(0, PERSISTENCE)
            };
            // Register for future requests if there is room.
            let mut reg = self.worlds.lock().unwrap();
            if reg.len() < api::MAX_WORLDS && !reg.contains_key(&key) {
                world.last_seen_ms = self.monotonic_now_ms();
                reg.insert(key.clone(), world);
            }
            return json(200, body);
        }

        // Bounded long-poll for spectators: wake every 150 ms, lazily advance
        // on each wake, return as soon as new chronicle events appear (or the
        // wait_ms budget — capped at 3 s server-side — runs out).
        let mut advanced_total = 0u64;
        let mut waited_ms = 0u64;
        if stream && wait_ms > 0 {
            while waited_ms < wait_ms {
                let has_new = {
                    let reg = self.worlds.lock().unwrap();
                    reg.get(&key).map(|w| w.has_events_since(since)).unwrap_or(false)
                };
                if has_new {
                    break;
                }
                thread::sleep(Duration::from_millis(150));
                waited_ms += 150;
                let now = self.monotonic_now_ms();
                let mut reg = self.worlds.lock().unwrap();
                if let Some(w) = reg.get_mut(&key) {
                    advanced_total += w.advance_to(now);
                }
            }
        }

        // Advance first (tight, lock-held) so lazy catch-up produces ledger
        // material BEFORE the journal-due check (mirrors the Spin route).
        let mut plan = None;
        {
            let mut reg = self.worlds.lock().unwrap();
            let w = reg.get_mut(&key).expect("registered worlds are never evicted");
            advanced_total += w.advance_to(self.monotonic_now_ms());
            w.wall_ms = self.wall_now_ms();
            if !stream {
                plan = if force_journal {
                    w.journal_plan_forced(w.wall_ms)
                } else {
                    w.journal_plan(w.wall_ms)
                };
            }
        }

        // worm#112 NPC World Journal (template fallback): at most once per
        // due day, same gate the Spin route applies after its LLM call.
        let journal_entry = plan.map(|(day, facts)| template_journal_entry(&facts, day, self.wall_now_ms()));

        let body = {
            let mut reg = self.worlds.lock().unwrap();
            let w = reg.get_mut(&key).expect("registered worlds are never evicted");
            advanced_total += w.advance_to(self.monotonic_now_ms());
            w.wall_ms = self.wall_now_ms();
            // Push the day's journal entry when still new (another request
            // may have written it while this one was building the view), or
            // always when explicitly requested via `?journal=1`.
            if let Some(entry) = journal_entry {
                if force_journal {
                    w.push_journal_entry_forced(entry);
                } else if w.living.journal.last_day < entry.day {
                    w.push_journal_entry(entry);
                }
            }
            if stream {
                w.stream_view(since, advanced_total, waited_ms, PERSISTENCE)
            } else {
                w.snapshot(advanced_total, PERSISTENCE)
            }
        };
        json(200, body)
    }

    /// worm#274: POST /api/world/:theme/force — the controlled debug seam.
    /// Mirrors the Spin route minus checkpoint persistence.
    fn world_force_route(&self, theme: &str, query: Option<&str>, body: &[u8]) -> (u16, &'static str, String) {
        api::stats::bump(&api::stats::WORLD);
        if !api::known_theme(theme) {
            return json(400, serde_json::json!({
                "error": format!("unknown theme '{theme}'"),
                "valid_themes": api::theme_values(),
            }));
        }
        let seed = match api::query_param(query, "seed") {
            Some(s) => match s.parse::<i32>() {
                Ok(v) => v,
                Err(_) => return bad_request("seed must be a 32-bit integer"),
            },
            None => api::default_seed(theme),
        };
        let v = match parse_json(body) {
            Some(v) => v,
            None => return bad_request("invalid JSON body"),
        };
        let front_want = v.get("front").and_then(|f| f.as_str()).map(str::to_string);
        let event_want = v.get("event").and_then(|e| e.as_str()).map(str::to_string);
        if front_want.is_some() && event_want.is_some() {
            return bad_request("provide either 'front' or 'event', not both");
        }
        if front_want.is_none() && event_want.is_none() {
            return bad_request("missing action: provide 'front' or 'event'");
        }
        if let Some(e) = event_want.as_deref() {
            if e != "next" {
                return bad_request(&format!("unsupported event '{e}' (only 'next' is supported)"));
            }
        }

        let key = format!("{theme}/{seed}");
        let now_ms = self.monotonic_now_ms();

        // Registered path (the common case): advance, apply the force,
        // snapshot. No checkpoint — in-memory is the whole story here.
        let mut forced: Option<String> = None;
        let (mut out, registered) = {
            let mut reg = self.worlds.lock().unwrap();
            match reg.get_mut(&key) {
                None => (serde_json::Value::Null, false),
                Some(w) => {
                    w.last_seen_ms = now_ms;
                    let advanced = w.advance_to(now_ms);
                    w.wall_ms = self.wall_now_ms();
                    match api::apply_force(w, front_want.as_deref(), event_want.is_some()) {
                        Ok(summary) => {
                            forced = Some(summary);
                            (w.snapshot(advanced, PERSISTENCE), true)
                        }
                        Err(e) => return bad_request(&e),
                    }
                }
            }
        };

        if !registered {
            // Transient path: first-touch force — create, apply, snapshot,
            // register for future requests if there is room.
            let mut world = World::new(theme, seed, now_ms, self.wall_now_ms());
            match api::apply_force(&mut world, front_want.as_deref(), event_want.is_some()) {
                Ok(summary) => forced = Some(summary),
                Err(e) => return bad_request(&e),
            }
            out = world.snapshot(0, PERSISTENCE);
            let mut reg = self.worlds.lock().unwrap();
            if reg.len() < api::MAX_WORLDS && !reg.contains_key(&key) {
                world.last_seen_ms = self.monotonic_now_ms();
                reg.insert(key.clone(), world);
            }
        }

        if let Some(obj) = out.as_object_mut() {
            obj.insert("forced".into(), serde_json::json!(forced));
        }
        json(200, out)
    }
}

/// worm#112 journal entry from the pure template fallback (the Spin build
/// tries the Dusk-local LLM first and falls back to exactly this).
fn template_journal_entry(facts: &world_journal::JournalFacts, day: u64, wall_now_ms: u64) -> world_journal::JournalEntry {
    world_journal::JournalEntry {
        day,
        wall_ms: wall_now_ms,
        author: facts.author_name.clone(),
        archetype: facts.author_archetype.clone(),
        text: world_journal::template_entry(facts),
        source: "template".to_string(),
    }
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

fn json(status: u16, value: serde_json::Value) -> (u16, &'static str, String) {
    (status, "application/json", serde_json::to_string(&value).unwrap_or_else(|_| "{}".to_string()))
}

fn html(body: &str) -> (u16, &'static str, String) {
    (200, "text/html; charset=utf-8", body.to_string())
}

fn bad_request(msg: &str) -> (u16, &'static str, String) {
    json(400, serde_json::json!({"error": msg}))
}

fn parse_json(body: &[u8]) -> Option<serde_json::Value> {
    serde_json::from_slice(body).ok()
}

trait PipeJson {
    fn pipe_json(self, status: u16) -> (u16, &'static str, String);
}

impl PipeJson for serde_json::Value {
    fn pipe_json(self, status: u16) -> (u16, &'static str, String) {
        json(status, self)
    }
}

// ---------------------------------------------------------------------------
// HTTP/1.1 over std::net (hand-rolled: no async runtime, no C deps)
// ---------------------------------------------------------------------------

/// Serve one connection: parse the request, route it, write one response.
/// `Connection: close` always — the spectator long-poll and browser fetches
/// don't need keep-alive, and it keeps the server trivially correct.
fn serve_connection(mut stream: TcpStream, app: Arc<Desktop>) {
    stream.set_read_timeout(Some(Duration::from_secs(15))).ok();
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    // Read until the header terminator (or the cap).
    let header_end = loop {
        if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
            break Some(pos + 4);
        }
        if buf.len() >= MAX_HEADERS {
            break None;
        }
        match stream.read(&mut tmp) {
            Ok(0) => break None,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(_) => break None,
        }
    };
    let Some(header_end) = header_end else {
        let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        return;
    };

    let head = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = head.split("\r\n");
    let Some(request_line) = lines.next() else { return };
    let mut parts = request_line.split(' ');
    let (method, raw_path) = match (parts.next(), parts.next()) {
        (Some(m), Some(p)) => (m, p),
        _ => {
            let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            return;
        }
    };
    // Content-Length (case-insensitive header scan).
    let mut content_length = 0usize;
    for line in lines.by_ref() {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse().unwrap_or(0).min(MAX_BODY);
            }
        }
    }
    // Body: everything read past the headers plus whatever the socket still
    // owes us (bounded by MAX_BODY).
    let mut body = buf[header_end..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(content_length - body.len());
                body.extend_from_slice(&tmp[..take]);
            }
            Err(_) => break,
        }
    }
    body.truncate(content_length);

    let (path, query) = match raw_path.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (raw_path, None),
    };
    let (status, ctype, out) = app.route(method, path, query, &body);
    write_response(&mut stream, status, ctype, &out);
}

fn write_response(stream: &mut TcpStream, status: u16, ctype: &str, body: &str) {
    let reason = match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "OK",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\ncontent-type: {ctype}\r\ncontent-length: {}\r\naccess-control-allow-origin: *\r\ncache-control: no-store\r\nconnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.len() > haystack.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|w| w == needle)
}

// ---------------------------------------------------------------------------
// Browser launch + main
// ---------------------------------------------------------------------------

/// Open the user's default browser at `url`. Spawned on a helper thread so a
/// slow launcher never delays serving, and failures only print (the URL is
/// always on stdout — headless/CI use passes --no-browser).
fn open_browser(url: &str) {
    let url = url.to_string();
    thread::spawn(move || {
        let spawned = (|| -> std::io::Result<()> {
            #[cfg(target_os = "macos")]
            std::process::Command::new("open").arg(&url).spawn()?;
            #[cfg(target_os = "linux")]
            std::process::Command::new("xdg-open").arg(&url).spawn()?;
            #[cfg(windows)]
            std::process::Command::new("cmd")
                .args(["/C", "start", "", &url])
                .spawn()?;
            Ok(())
        })();
        if let Err(e) = spawned {
            eprintln!("note: could not open a browser ({e}); visit {url} manually");
        }
    });
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut no_browser = false;
    let mut port: u16 = 0;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--no-browser" => no_browser = true,
            "--port" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse().ok()) {
                    Some(p) => port = p,
                    None => {
                        eprintln!("--port needs a number");
                        std::process::exit(2);
                    }
                }
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }

    let listener = match TcpListener::bind(("127.0.0.1", port)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("could not bind 127.0.0.1:{port}: {e}");
            std::process::exit(1);
        }
    };
    let bound = listener.local_addr().expect("bound listener has an address");
    let url = format!("http://{bound}/");
    let app = Arc::new(Desktop::new());

    println!("worm-desktop is serving {url}");
    println!("Same Rust brains as the Spin component; worlds live in this process only (Ctrl-C stops).");
    if no_browser {
        println!("(--no-browser: open {url} yourself)");
    } else {
        open_browser(&url);
    }
    let _ = std::io::stdout().flush();

    for stream in listener.incoming() {
        match stream {
            Ok(s) => {
                let app = Arc::clone(&app);
                thread::spawn(move || serve_connection(s, app));
            }
            Err(e) => eprintln!("connection error: {e}"),
        }
    }
}

// ---------------------------------------------------------------------------
// Route-level tests (native only; run with:
//   cargo test --features desktop --bin worm-desktop)
// ---------------------------------------------------------------------------

#[cfg(test)]
#[path = "../worm_desktop_tests.rs"]
mod tests;
