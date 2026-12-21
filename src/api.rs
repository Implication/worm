//! Platform-neutral API core (worm#347): the wire contract and pure helpers
//! shared by the Spin component (wasm32-wasip2, `spin_app`) and the native
//! desktop binary (`src/bin/worm_desktop.rs`, feature `desktop`). Nothing
//! here may touch spin-sdk or WASI types — both transports link this crate.

use crate::brains;
use crate::world_sim::World;
use std::sync::Mutex;

/// Which engine source the client asked for. Unknown/missing -> "all"
/// (fail open to both local models rather than silently freezing the worm).
pub fn engine_of(query: Option<&str>) -> &'static str {
    for part in query.unwrap_or("").split('&') {
        if let Some(v) = part.strip_prefix("engine=") {
            if v == "halogen" { return "halogen"; }
            if v == "vllm" { return "vllm"; }
        }
    }
    "all"
}

pub const UI: &str = include_str!("../ui/index.html");
/// Bundled ES-module client (esbuild; see ui/package.json). Embedded at
/// compile time so the scratch image needs no static file layer. Rebuild
/// with `npm --prefix ui run build` before `cargo build`.
pub const UI_BUNDLE: &str = include_str!("../ui/dist/bundle.js");
/// Director head names + value strings — the /api/director and /api/meta wire
/// contract; must match the renderer's world_axis! enums exactly.
pub const HEADS: [(&str, &[&str]); 9] = [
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
pub const CURATED: [(&str, &[usize]); 16] = [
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
pub mod stats {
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
pub static PROMPTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub const MAX_WORLDS: usize = 16;
pub const API_PAGE: &str = r#"<!doctype html><meta charset="utf-8"><title>Worm Lab Spin API</title>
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

/// Theme vocabulary straight from the HEADS wire contract (single source of
/// truth shared with /api/meta and the client).
pub fn theme_values() -> &'static [&'static str] {
    HEADS.iter().find(|(n, _)| *n == "theme").map(|(_, v)| *v).unwrap_or(&[])
}

pub fn known_theme(t: &str) -> bool {
    theme_values().contains(&t)
}

/// Default world seed per theme: FNV-1a of the theme name (the same constant
/// the director featurizer uses), so every theme gets a distinct default
/// world. `?seed=` overrides.
pub fn default_seed(theme: &str) -> i32 {
    let mut h: u32 = 2166136261;
    for b in theme.as_bytes() {
        h = (h ^ (*b as u32)).wrapping_mul(16777619);
    }
    h as i32
}

/// First value of a `name=value` query parameter (engine_of style).
pub fn query_param<'q>(query: Option<&'q str>, name: &str) -> Option<&'q str> {
    for part in query.unwrap_or("").split('&') {
        if let Some(v) = part.strip_prefix(name).and_then(|v| v.strip_prefix('=')) {
            return Some(v);
        }
    }
    None
}

/// Apply a worm#274 force action to a world and return a short summary of what
/// was forced. `front` opens that weather; `next_event` advances the landmark
/// to its next visible change. Exactly one should be set (the route validates).
pub fn apply_force(w: &mut World, front: Option<&str>, next_event: bool) -> Result<String, String> {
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

pub fn director_patch(text: &str) -> serde_json::Value {
    let idx = brains::director(text);
    let mut patch = serde_json::Map::new();
    for (i, (name, values)) in HEADS.iter().enumerate() {
        patch.insert(name.to_string(), serde_json::json!(values[idx[i]]));
    }
    serde_json::Value::Object(patch)
}

/// Parse the sensors array into the v2 12-dim contract — exactly 12 entries,
/// no shim. Per Dusk's decision on issue #64 the legacy 8-dim v1 callers are
/// dropped, not shimmed: anything else is a 400 naming the expected length.
pub fn parse_sensors(v: &serde_json::Value) -> anyhow::Result<[f32; 12]> {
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

pub fn with_banner(page: &str) -> String {
    let banner = r#"<div style="position:fixed;bottom:8px;right:8px;background:#0f172a;color:#22d3ee;border:1px solid #22d3ee;border-radius:8px;padding:4px 10px;font:12px ui-monospace,monospace;z-index:99"><a style="color:#4ade80" href="./api">server brains API</a></div>"#;
    page.replacen("</body>", &format!("{}</body>", banner), 1)
}

