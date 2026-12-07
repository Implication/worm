//! Deterministic weather & hazard cue overlay (issue #6).
//!
//! The neural director emits the five classic heads (speed/theme/walls/obstacles/food).
//! Weather and the PATROL obstacle variant are selected by this deterministic word
//! layer instead — the same philosophy as the WORLD_CUES table in ui/index.html:
//! plain-language prompts should behave predictably instead of relying on the tiny
//! MLP's vibes. Token-based matching keeps the dependency list untouched (no regex).
//!
//! Parity rules with the JS table:
//! - negations win: "no fog" reads CLEAR, never FOG
//! - bare "rain" is deliberately NOT a weather cue, because "code rain" /
//!   "green rain" belong to the MATRIX theme; "raining"/"rainy"/"rainfall" still count
//! - priority within weather: negation > storm > rain > fog > clear
//!
//! Mirrored in `ui/index.html` (WORLD_CUES) — keep the two in sync when editing.

pub const WEATHERS: [&str; 4] = ["CLEAR", "RAIN", "FOG", "STORM"];

fn tokenize(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

fn contains(tokens: &[String], words: &[&str]) -> bool {
    tokens.iter().any(|t| words.contains(&t.as_str()))
}

fn has_bigram(tokens: &[String], first: &str, seconds: &[&str]) -> bool {
    tokens
        .windows(2)
        .any(|w| w[0] == first && seconds.contains(&w[1].as_str()))
}

fn negated(tokens: &[String], subjects: &[&str]) -> bool {
    tokens.windows(2).any(|w| {
        (w[0] == "no" || w[0] == "not" || w[0] == "without" || w[0] == "never")
            && subjects.contains(&w[1].as_str())
    })
}

const WEATHER_SUBJECTS: &[&str] = &[
    "rain", "raining", "rainy", "rainfall", "storm", "storms", "stormy", "fog", "foggy", "mist",
    "misty", "haze", "hazy",
];

/// Weather head from free text; `None` when the prompt says nothing about weather.
pub fn weather_cue(text: &str) -> Option<&'static str> {
    let t = tokenize(text);
    if negated(&t, WEATHER_SUBJECTS) {
        return Some("CLEAR");
    }
    if has_bigram(&t, "clear", &["skies", "weather"]) || has_bigram(&t, "dry", &["weather"]) {
        return Some("CLEAR");
    }
    if contains(
        &t,
        &[
            "storm",
            "storms",
            "stormy",
            "thunder",
            "lightning",
            "monsoon",
            "tempest",
            "hurricane",
            "downpour",
            "blizzard",
            "hail",
        ],
    ) {
        return Some("STORM");
    }
    // bare "rain" excluded on purpose — see module docs
    if contains(
        &t,
        &[
            "drizzle",
            "drizzles",
            "drizzling",
            "shower",
            "showers",
            "raining",
            "rainy",
            "rainfall",
            "wet",
            "soaked",
            "puddle",
            "puddles",
            "damp",
        ],
    ) {
        return Some("RAIN");
    }
    if contains(
        &t,
        &[
            "fog", "fogs", "foggy", "mist", "misty", "haze", "hazy", "smog", "overcast", "cloudy",
            "murky", "gloomy",
        ],
    ) {
        return Some("FOG");
    }
    if contains(&t, &["clear", "sunny", "cloudless", "fair", "dry"]) {
        return Some("CLEAR");
    }
    None
}

/// True when the prompt asks for patrolling / moving hazard blocks
/// (the PATROL obstacle variant from issue #6).
pub fn patrol_cue(text: &str) -> bool {
    let t = tokenize(text);
    if contains(
        &t,
        &["patrol", "patrols", "patrolling", "patrolled", "roaming"],
    ) {
        return true;
    }
    has_bigram(
        &t,
        "moving",
        &["wall", "walls", "obstacle", "obstacles", "block", "blocks"],
    ) || has_bigram(&t, "closing", &["wall", "walls", "block", "blocks"])
        || has_bigram(&t, "animated", &["obstacle", "obstacles"])
        || has_bigram(&t, "dynamic", &["obstacle", "obstacles"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issue_example_stormy_night() {
        assert_eq!(
            weather_cue("stormy night with patrolling walls"),
            Some("STORM")
        );
        assert!(patrol_cue("stormy night with patrolling walls"));
    }

    #[test]
    fn fog_and_patrol_are_independent() {
        assert_eq!(weather_cue("foggy morning, slow zen pace"), Some("FOG"));
        assert!(!patrol_cue("foggy morning, slow zen pace"));
        assert!(patrol_cue("moving walls close in"));
        assert_eq!(weather_cue("moving walls close in"), None);
    }

    #[test]
    fn code_rain_stays_a_theme_not_weather() {
        assert_eq!(weather_cue("hacker terminal with green code rain"), None);
        assert!(!patrol_cue("hacker terminal with green code rain"));
    }

    #[test]
    fn negations_read_clear() {
        assert_eq!(weather_cue("no fog today"), Some("CLEAR"));
        assert_eq!(weather_cue("without rain or storms"), Some("CLEAR"));
        assert_eq!(weather_cue("clear skies, dry weather"), Some("CLEAR"));
    }

    #[test]
    fn rain_family_without_bare_rain() {
        assert_eq!(weather_cue("heavy drizzle and puddles"), Some("RAIN"));
        assert_eq!(weather_cue("it is raining outside"), Some("RAIN"));
        assert_eq!(weather_cue("thunder and lightning"), Some("STORM"));
    }

    #[test]
    fn silence_is_none() {
        assert_eq!(weather_cue(""), None);
        assert_eq!(weather_cue("turbo neon feast"), None);
        assert!(!patrol_cue("turbo neon feast"));
    }

    #[test]
    fn patrol_word_family() {
        for text in [
            "patrol mode",
            "patrolling blocks",
            "roaming hazards",
            "dynamic obstacles",
            "animated obstacles",
        ] {
            assert!(patrol_cue(text), "expected patrol cue in {text:?}");
        }
        assert!(!patrol_cue("rocky maze with pillars"));
    }
}
