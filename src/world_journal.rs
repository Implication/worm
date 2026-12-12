//! The NPC World Journal / Devlog (worm#112) — pure half.
//!
//! Once per world day, one Named NPC Resident writes a short, weird,
//! in-character journal entry synthesized from the real structured world:
//! recent World Mutation Ledger events, resident states, district aggregates
//! and the active weather front. This module holds everything that must stay
//! deterministic and host-testable:
//!
//!   * [`build_prompt`] — the compact inference prompt fed to the local
//!     endpoint (the async fetch half lives in `lib.rs::world_route`, the
//!     only place that may touch WASI HTTP);
//!   * [`template_entry`] — the deterministic fallback when the upstream is
//!     offline or disabled (an acceptance contract, never an error path);
//!   * [`is_due`] / [`author_index`] — the once-per-world-day cache gate and
//!     the rotating authorship;
//!   * [`JournalState`] / [`JournalEntry`] — the cached ring that rides the
//!     world checkpoint (= Spin KV).
//!
//! World day = the UTC day index `wall_ms / WORLD_DAY_MS` — a stable,
//! instance-independent cache key (the client's display-only "Day N" in
//! world-feed.js is chronicle-epoch-relative and never touches this).
//!
//! Pure `std` + serde only: no WASI imports, unit-tested on the host.
use serde::{Deserialize, Serialize};

/// One world day in milliseconds — mirrors `WORLD_DAY_MS` in
/// ui/src/world-feed.js (display side); here it is the cache-key partition.
pub const WORLD_DAY_MS: u64 = 86_400_000;

/// Bounded entry ring kept in the checkpoint (newest wins).
pub const JOURNAL_CAP: usize = 8;

/// Hard cap on one entry's text (feed rows render it in full; the client's
/// chronicle sanitizer allows up to 240 — stay under it).
pub const JOURNAL_TEXT_CAP: usize = 200;

/// Recent ledger events folded into the prompt (bounded prompt material).
pub const PROMPT_EVENT_CAP: usize = 12;

/// Inference knobs for the journal completion (verified against the
/// allowlisted local endpoint 2026-12-12: ~2 s for a 200-token entry with
/// thinking disabled).
pub const LLM_MAX_TOKENS: u32 = 200;
pub const LLM_TEMPERATURE: f64 = 0.8;

/// System message pinning the voice: short, weird, in character, grounded.
pub const SYSTEM_PROMPT: &str = "You are a resident of a strange voxel world writing your world journal. \
Reply with plain text only: no quotes, no markdown, no preamble, no narration outside the journal.";

/// Extra real-time cooldown between entries (worm#112 "configurable
/// cooldown"). 0 = purely at most once per world day; raise (e.g.
/// `2 * WORLD_DAY_MS`) to thin the cadence further.
pub const JOURNAL_COOLDOWN_MS: u64 = 0;

// ---------------------------------------------------------------------------
// Cached state
// ---------------------------------------------------------------------------

/// One cached journal entry (checkpointed inside the world's `living` block).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JournalEntry {
    /// World day (UTC-day index) this entry was written for.
    pub day: u64,
    /// Wall-clock ms at generation (cooldown base + feed display metadata).
    pub wall_ms: u64,
    /// Authoring resident's name.
    pub author: String,
    /// Authoring resident's archetype (HERO | VILLAIN | KEEPER | ANOMALY).
    pub archetype: String,
    /// The entry text (≤ JOURNAL_TEXT_CAP chars, single line).
    pub text: String,
    /// "llm" when the local endpoint wrote it, "template" for the fallback.
    pub source: String,
}

/// Journal cache state — rides the world checkpoint (Spin KV). Additive
/// `serde(default)` field: pre-#112 v2 checkpoints parse with a default
/// journal, so no CHECKPOINT_VERSION bump is needed (and old binaries ignore
/// the field — LivingWorld has no deny_unknown_fields).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct JournalState {
    /// Day index of the newest entry (0 = never written).
    pub last_day: u64,
    /// Wall-clock ms of the newest entry (cooldown base).
    pub last_wall_ms: u64,
    /// Bounded ring (JOURNAL_CAP), oldest first.
    pub entries: Vec<JournalEntry>,
}

// ---------------------------------------------------------------------------
// Prompt material (owned copies — safe to carry across awaits)
// ---------------------------------------------------------------------------

/// One recent ledger mutation, prompt-ready.
#[derive(Debug, Clone)]
pub struct JournalEvent {
    pub kind: String,
    pub sx: i32,
    pub sy: i32,
    pub surface: Option<String>,
}

/// One resident's summarized state, prompt-ready.
#[derive(Debug, Clone)]
pub struct JournalResident {
    pub name: String,
    pub archetype: String,
    pub mood: String,
    pub state: String,
    pub visited: u64,
}

/// Everything the generator knows about the world right now — the prompt and
/// the template fallback are both pure functions of this.
#[derive(Debug, Clone)]
pub struct JournalFacts {
    pub theme: String,
    pub seed: i32,
    pub day: u64,
    pub tick: u64,
    /// Active front weather, or "CLEAR".
    pub weather: String,
    pub author_name: String,
    pub author_archetype: String,
    /// World-wide mark aggregates (built / damaged / coated slots).
    pub built: u32,
    pub damaged: u32,
    pub coated: u32,
    /// The most recent ledger entries (≤ PROMPT_EVENT_CAP, oldest first).
    pub events: Vec<JournalEvent>,
    /// The full resident cast (bounded by the cast size).
    pub residents: Vec<JournalResident>,
}

// ---------------------------------------------------------------------------
// Gate + authorship
// ---------------------------------------------------------------------------

/// Rotating authorship: world day `day` is written by cast member
/// `day % cast_len` — every resident gets the pen in turn, deterministically.
pub fn author_index(day: u64, cast_len: usize) -> usize {
    if cast_len == 0 {
        return 0;
    }
    (day % cast_len as u64) as usize
}

/// Is a new journal entry due? Gates, in order:
///   1. the world must have material to summarize (at least one ledger entry),
///   2. at most once per world day (`day > last_day`),
///   3. the configurable real-time cooldown has elapsed since the last entry.
pub fn is_due(
    state: &JournalState,
    day: u64,
    now_wall_ms: u64,
    has_material: bool,
    cooldown_ms: u64,
) -> bool {
    if !has_material {
        return false;
    }
    if day <= state.last_day {
        return false;
    }
    if state.last_day != 0 && now_wall_ms.saturating_sub(state.last_wall_ms) < cooldown_ms {
        return false;
    }
    true
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

fn event_line(e: &JournalEvent) -> String {
    match e.kind.as_str() {
        "COAT" => format!(
            "COAT {} at slot ({},{})",
            e.surface.as_deref().unwrap_or("a surface"),
            e.sx,
            e.sy
        ),
        _ => format!("{} at slot ({},{})", e.kind, e.sx, e.sy),
    }
}

/// The compact inference prompt: identity + today's recorded world + voice
/// constraints. Bounded material (≤ PROMPT_EVENT_CAP events, cast states) so
/// the prompt stays small enough for a fast completion.
pub fn build_prompt(f: &JournalFacts) -> String {
    let mut out = String::with_capacity(768);
    out.push_str(&format!(
        "You are {}, a {} resident of the {} world (seed {}), writing today's world journal.\n",
        f.author_name, f.author_archetype, f.theme, f.seed
    ));
    out.push_str("Today's world, as recorded:\n");
    out.push_str(&format!("- weather: {}\n", f.weather));
    out.push_str(&format!(
        "- structures: {} built, {} damaged, {} freshly coated\n",
        f.built, f.damaged, f.coated
    ));
    if f.events.is_empty() {
        out.push_str("- recent mutations: none yet — the world is rehearsing\n");
    } else {
        let lines: Vec<String> = f.events.iter().map(event_line).collect();
        out.push_str(&format!("- recent mutations: {}\n", lines.join("; ")));
    }
    let neighbors: Vec<String> = f
        .residents
        .iter()
        .map(|r| {
            format!(
                "{} ({}) is {}/{} with {} visits",
                r.name, r.archetype, r.mood, r.state, r.visited
            )
        })
        .collect();
    out.push_str(&format!("- neighbors: {}\n", neighbors.join("; ")));
    out.push_str(
        "Write 2-3 short sentences in your own voice: strange, in character, and grounded \
ONLY in the events above. Never invent events. Plain text only.",
    );
    out
}

// ---------------------------------------------------------------------------
// Deterministic template fallback
// ---------------------------------------------------------------------------

/// splitmix64-style finalizer — deterministic phrase/variety picks without
/// touching the world's RNG stream (the journal must not perturb simulation
/// determinism).
fn mix(a: u64, b: u64) -> u64 {
    let mut h = a
        .wrapping_mul(0x9e3779b97f4a7c15)
        .wrapping_add(b.wrapping_mul(0xc2b2ae3d27d4eb4f));
    h ^= h >> 30;
    h = h.wrapping_mul(0xbf58476d1ce4e5b9);
    h ^= h >> 27;
    h = h.wrapping_mul(0x94d049bb133111eb);
    h ^= h >> 31;
    h
}

fn event_phrase(e: &JournalEvent) -> String {
    match e.kind.as_str() {
        "CONSTRUCT" => format!("something rise at slot ({},{}) that nobody claimed", e.sx, e.sy),
        "DAMAGE" => format!("a crack open its mouth at slot ({},{})", e.sx, e.sy),
        "COLLAPSE" => format!("a structure forget how to stand at slot ({},{})", e.sx, e.sy),
        "REPAIR" => format!("someone un-break a wound at slot ({},{})", e.sx, e.sy),
        "COAT" => format!(
            "the {} creep over slot ({},{})",
            e.surface.as_deref().unwrap_or("sky"),
            e.sx,
            e.sy
        ),
        _ => format!("something unnamed happen at slot ({},{})", e.sx, e.sy),
    }
}

fn archetype_closers(archetype: &str) -> &'static [&'static str] {
    match archetype {
        "HERO" => &[
            "I will keep what is left standing.",
            "Guardianship is mostly standing very still.",
            "The watch continues, obviously.",
        ],
        "VILLAIN" => &[
            "I counted the ruins twice. They counted me.",
            "Every crack is a door, eventually.",
            "I did nothing today. Magnificently.",
        ],
        "KEEPER" => &[
            "I swept the fresh coatings anyway. Order is seasonal.",
            "The moss keeps better records than I do.",
            "Nothing lost here that sweeping cannot fix.",
        ],
        _ => &[
            // ANOMALY (and anything unmapped): the storm is the show.
            "The weather tasted of static. More, please.",
            "I was not here. The journal insists otherwise.",
            "Delight is a shape. Today it is yours.",
        ],
    }
}

fn sky_phrase(weather: &str, pick: usize) -> String {
    let w = weather.to_lowercase();
    match pick % 3 {
        0 => format!("the sky wore {w}"),
        1 => format!("the weather wrote {w} across the district"),
        _ => format!("{w} was the only agenda today"),
    }
}

/// Append whole sentences while they fit the cap (the first sentence always
/// lands, hard-truncated if it alone exceeds it) — the fallback never
/// overflows the feed row and never cuts mid-thought when it can help it.
fn fit_sentences(parts: &[String], cap: usize) -> String {
    let mut out = String::new();
    for (i, p) in parts.iter().enumerate() {
        let sep = if out.is_empty() { "" } else { " " };
        if out.chars().count() + sep.chars().count() + p.chars().count() > cap && i > 0 {
            break;
        }
        out.push_str(sep);
        out.push_str(p);
    }
    if out.chars().count() > cap {
        out = out.chars().take(cap).collect();
    }
    out
}

/// The deterministic fallback entry: same facts ⇒ byte-identical text (no
/// RNG stream, no wall clock beyond what the caller stamped). Grounded in the
/// same material as the prompt, in the author's archetype voice.
pub fn template_entry(f: &JournalFacts) -> String {
    let h = mix(f.seed as u64 ^ 0x574f5552, f.day ^ (f.tick as u64).wrapping_mul(31));
    let weather = if f.weather.is_empty() { "CLEAR" } else { &f.weather };
    let s1 = format!(
        "{} records: {} while {} structures stood, {} ached and {} wore fresh coats.",
        f.author_name,
        sky_phrase(weather, (h % 3) as usize),
        f.built,
        f.damaged,
        f.coated
    );
    let s2 = match f.events.last() {
        Some(e) => format!("I watched {}.", event_phrase(e)),
        None => "the ledger stayed quiet; the world rehearsed itself.".to_string(),
    };
    let closers = archetype_closers(&f.author_archetype);
    let s3 = closers[(h >> 16) as usize % closers.len()].to_string();
    fit_sentences(&[s1, s2, s3], JOURNAL_TEXT_CAP)
}

// ---------------------------------------------------------------------------
// Output sanitization (LLM text → feed-safe single line)
// ---------------------------------------------------------------------------

/// Collapse whitespace/newlines to single spaces, strip one layer of wrapping
/// quotes and any code-fence backticks, cap at JOURNAL_TEXT_CAP (char-safe).
/// None when nothing usable remains — the caller falls back to the template.
pub fn sanitize_text(raw: &str) -> Option<String> {
    let mut out = String::with_capacity(raw.len().min(512));
    let mut prev_space = true; // trim leading whitespace
    for ch in raw.trim().chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    let trimmed = out.trim();
    let trimmed = trimmed.trim_matches(|c| c == '"' || c == '\'' || c == '`').trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().count() > JOURNAL_TEXT_CAP {
        return Some(trimmed.chars().take(JOURNAL_TEXT_CAP).collect());
    }
    Some(trimmed.to_string())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(day: u64) -> JournalFacts {
        JournalFacts {
            theme: "CYBER".to_string(),
            seed: 1337,
            day,
            tick: 4_200,
            weather: "RAIN".to_string(),
            author_name: "Vex of the Short Cut".to_string(),
            author_archetype: "VILLAIN".to_string(),
            built: 3,
            damaged: 1,
            coated: 2,
            events: vec![
                JournalEvent { kind: "CONSTRUCT".to_string(), sx: 4, sy: 2, surface: None },
                JournalEvent { kind: "COAT".to_string(), sx: 5, sy: 3, surface: Some("water".to_string()) },
            ],
            residents: vec![
                JournalResident { name: "Captain Meridian".to_string(), archetype: "HERO".to_string(), mood: "CALM".to_string(), state: "IDLE".to_string(), visited: 2 },
                JournalResident { name: "Vex of the Short Cut".to_string(), archetype: "VILLAIN".to_string(), mood: "DELIGHTED".to_string(), state: "WANDER".to_string(), visited: 0 },
            ],
        }
    }

    #[test]
    fn author_rotation_covers_the_cast() {
        assert_eq!(author_index(0, 4), 0);
        assert_eq!(author_index(5, 4), 1);
        assert_eq!(author_index(100, 4), 0);
        // Degenerate casts never panic (the route guards before calling).
        assert_eq!(author_index(3, 1), 0);
        assert_eq!(author_index(3, 0), 0);
    }

    #[test]
    fn is_due_gates_on_material_day_and_cooldown() {
        let s = JournalState::default();
        let day = 20_000u64;
        let now = WORLD_DAY_MS * day + 5_000;
        // No material to summarize ⇒ defer.
        assert!(!is_due(&s, day, now, false, 0));
        // Material + a fresh day ⇒ due.
        assert!(is_due(&s, day, now, true, 0));
        // Same day ⇒ at most once per world day.
        let written = JournalState { last_day: day, last_wall_ms: now, entries: Vec::new() };
        assert!(!is_due(&written, day, now + 3_600_000, true, 0));
        // Next world day ⇒ due again.
        assert!(is_due(&written, day + 1, WORLD_DAY_MS * (day + 1), true, 0));
        // A configurable cooldown floors the cadence across day boundaries.
        assert!(!is_due(&written, day + 1, WORLD_DAY_MS * (day + 1), true, 2 * WORLD_DAY_MS));
        assert!(is_due(&written, day + 3, WORLD_DAY_MS * (day + 3), true, 2 * WORLD_DAY_MS));
    }

    #[test]
    fn prompt_is_compact_and_grounded() {
        let f = facts(20_000);
        let p = build_prompt(&f);
        assert!(p.contains("Vex of the Short Cut"), "prompt names the author");
        assert!(p.contains("VILLAIN"), "prompt names the archetype");
        assert!(p.contains("CONSTRUCT at slot (4,2)"), "prompt carries the ledger");
        assert!(p.contains("COAT water at slot (5,3)"), "prompt carries coat surfaces");
        assert!(p.contains("Captain Meridian (HERO) is CALM/IDLE with 2 visits"), "prompt carries residents");
        assert!(p.contains("weather: RAIN"), "prompt carries the front");
        assert!(p.len() < 1_500, "prompt too long: {} chars", p.len());
    }

    #[test]
    fn template_is_deterministic_grounded_and_bounded() {
        let f = facts(20_000);
        let a = template_entry(&f);
        let b = template_entry(&f);
        assert_eq!(a, b, "fallback must be reproducible");
        assert!(a.contains("Vex of the Short Cut"), "fallback names the author");
        assert!(a.chars().count() <= JOURNAL_TEXT_CAP, "fallback exceeds cap: {a}");
        assert!(!a.contains('\n'), "fallback stays single-line");
        // Grounded in the recorded weather + the last event.
        assert!(a.to_lowercase().contains("rain"), "fallback reflects the front: {a}");
        assert!(a.contains("slot (5,3)"), "fallback reflects the latest mutation: {a}");
        // An event-less world still gets a clean entry.
        let mut quiet = facts(20_001);
        quiet.events.clear();
        let qt = template_entry(&quiet);
        assert!(qt.contains("rehearsed itself"), "quiet-world fallback: {qt}");
        assert!(qt.chars().count() <= JOURNAL_TEXT_CAP);
    }

    #[test]
    fn sanitize_text_collapses_quotes_and_caps() {
        assert_eq!(sanitize_text("  hello   world \n again ").as_deref(), Some("hello world again"));
        assert_eq!(sanitize_text("\"quoted entry\"").as_deref(), Some("quoted entry"));
        assert_eq!(sanitize_text("```fenced```").as_deref(), Some("fenced"));
        assert_eq!(sanitize_text("   \n\t "), None);
        assert_eq!(sanitize_text(""), None);
        let long = "x".repeat(JOURNAL_TEXT_CAP + 50);
        assert_eq!(sanitize_text(&long).unwrap().chars().count(), JOURNAL_TEXT_CAP);
        // Char-safe truncation of multi-byte text.
        let uni = "é".repeat(JOURNAL_TEXT_CAP + 10);
        let cut = sanitize_text(&uni).unwrap();
        assert!(cut.chars().count() <= JOURNAL_TEXT_CAP);
        assert!(cut.chars().all(|c| c == 'é'));
    }
}