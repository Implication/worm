//! The plain-language world cue layer — the deterministic word→attribute
//! matcher that sits *on top of* the neural director.
//!
//! The JS client implemented this as a table of regexes; here it is a table of
//! literal phrases matched case-insensitively. Same ordering (negations first
//! so "not so fast" reads SLOW, not TURBO), same first-match-wins-per-attribute
//! semantics, and no `regex` crate in the wasm bundle.

/// Which world attribute a cue sets.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum CueAttr {
    Speed,
    Theme,
    Walls,
    Obstacles,
    Food,
    Atmosphere,
    Scene,
    Clouds,
    TimeOfDay,
}

struct CueRule {
    attr: CueAttr,
    value: &'static str,
    phrases: &'static [&'static str],
}

/// Ordered cue table, transcribed 1:1 from the JS `WORLD_CUES` regexes.
/// Order matters: earlier rules win an attribute, so negation phrases are
/// listed before the positive ones they negate.
const CUES: &[CueRule] = &[
    // ---- speed (negations first so "not so fast" reads SLOW, not TURBO) ----
    CueRule {
        attr: CueAttr::Speed,
        value: "SLOW",
        phrases: &[
            "no turbo",
            "not fast",
            "not so fast",
            "dont turbo",
            "don't turbo",
            "dont go turbo",
            "don't go turbo",
            "ease off",
            "slow it down",
            "slower it down",
            "slowing it down",
            "cut the speed",
        ],
    },
    CueRule {
        attr: CueAttr::Speed,
        value: "TURBO",
        phrases: &[
            "turbo",
            "hyper",
            "zoom",
            "blazing",
            "rapid",
            "speedup",
            "speed up",
            "faster",
            "quicker",
            "full speed",
            "full throttle",
            "floor it",
            "gas it",
            "max speed",
            "maximum speed",
            "warp",
        ],
    },
    CueRule {
        attr: CueAttr::Speed,
        value: "SLOW",
        phrases: &[
            "slow",
            "zen",
            "calm",
            "chill",
            "leisurely",
            "snail",
            "relaxed",
            "slower",
            "low speed",
            "lower speed",
            "turtle",
            "meditat",
            "serene",
        ],
    },
    CueRule {
        attr: CueAttr::Speed,
        value: "NORMAL",
        phrases: &[
            "normal",
            "normally",
            "default",
            "medium",
            "steady",
            "balanced",
            "standard",
            "middle",
        ],
    },
    // ---- theme ----
    CueRule {
        attr: CueAttr::Theme,
        value: "CYBER",
        phrases: &[
            "cyber",
            "neon",
            "synth",
            "retrowave",
            "retro wave",
            "vaporwave",
            "vapor wave",
            "electric",
            "nightcity",
            "night city",
            "futuristic",
            "futurlistic",
            "80s",
            "80",
            "arcade",
            "glow",
        ],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "MATRIX",
        phrases: &[
            "matrix",
            "hacker",
            "terminal",
            "green code",
            "green rain",
            "green screen",
            "code rain",
            "coderain",
            "mainframe",
            "glitch",
            "digits",
            "binary",
        ],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "GARDEN",
        phrases: &[
            "garden",
            "floral",
            "meadow",
            "pastoral",
            "bloom",
            "spring",
            "botanic",
            "countryside",
            "farm",
            "picnic",
            "pollen",
            "blossom",
        ],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "VOLCANO",
        phrases: &[
            "volcano",
            "lava",
            "magma",
            "inferno",
            "fire",
            "molten",
            "ember",
            "ash",
            "hellscape",
            "fiery",
            "burning",
            "blaze",
        ],
    },
    // ---- extended + holiday themes (LUNAR before NEWYEAR: "lunar new
    // year" contains "new year"; DUSK last so specific holidays win) ----
    CueRule {
        attr: CueAttr::Theme,
        value: "LUNAR",
        phrases: &["lunar new year", "chinese new year", "lunar", "red envelope", "lantern festival"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "JULY4",
        phrases: &["fourth of july", "july fourth", "july 4", "independence day", "fireworks"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "STPATRICK",
        phrases: &["st patrick", "st. patrick", "stpats", "shamrock", "leprechaun", "irish"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "THANKSGIVING",
        phrases: &["thanksgiving", "turkey day", "turkey", "harvest feast", "pilgrim"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "CHRISTMAS",
        phrases: &["christmas", "xmas", "santa", "noel", "yule", "winter holiday", "holiday"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "HALLOWEEN",
        phrases: &["halloween", "spooky", "horror", "pumpkin", "jack o lantern", "haunted house"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "VALENTINE",
        phrases: &["valentine", "valentines", "cupid", "love", "hearts"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "EASTER",
        phrases: &["easter", "bunny", "easter egg", "pastel"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "NEWYEAR",
        phrases: &["new year", "new years", "nye", "countdown", "champagne"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "DIWALI",
        phrases: &["diwali", "deepavali", "festival of lights", "diya"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "ARCTIC",
        phrases: &["arctic", "frozen", "glacier", "polar", "ice world", "snowland"],
    },
    CueRule {
        attr: CueAttr::Theme,
        value: "DUSK",
        phrases: &["dusk", "twilight"],
    },
    // ---- walls (negations first so "no portals" reads SOLID, not WRAP) ----
    CueRule {
        attr: CueAttr::Walls,
        value: "SOLID",
        phrases: &[
            "no portal",
            "no portals",
            "no wrap",
            "dont wrap",
            "don't wrap",
            "solid wall",
            "solid walls",
            "closed walls",
            "closed arena",
            "hard wall",
            "hard walls",
            "walled",
            "fenced",
            "bounded",
            "crash",
        ],
    },
    CueRule {
        attr: CueAttr::Walls,
        value: "WRAP",
        phrases: &[
            "wrap",
            "portal",
            "edgeless",
            "infinite",
            "wraparound",
            "ghost wall",
            "ghost walls",
            "pass through",
            "through the walls",
        ],
    },
    // ---- obstacles (negations first so "no obstacles" reads CLEAR, not MAZE) --
    CueRule {
        attr: CueAttr::Obstacles,
        value: "CLEAR",
        phrases: &[
            "no rocks",
            "no obstacles",
            "no hazards",
            "no traps",
            "without rocks",
            "without obstacles",
            "without hazards",
            "without traps",
            "obstacle-free",
            "obstacle free",
            "free of",
        ],
    },
    CueRule {
        attr: CueAttr::Obstacles,
        value: "MAZE",
        phrases: &[
            "maze",
            "labyrinth",
            "rocky",
            "pillars",
            "hazards",
            "traps",
            "minefield",
            "gauntlet",
            "dodge",
            "spikes",
            "danger",
        ],
    },
    CueRule {
        attr: CueAttr::Obstacles,
        value: "CLEAR",
        phrases: &[
            "clear", "open", "empty", "blank", "clean", "safe", "unguarded",
        ],
    },
    // ---- food (negations first so "no apples" reads SINGLE) ----
    CueRule {
        attr: CueAttr::Food,
        value: "SINGLE",
        phrases: &["no apples", "zero apples", "without apples"],
    },
    CueRule {
        attr: CueAttr::Food,
        value: "FRENZY",
        phrases: &[
            "frenzy",
            "swarm",
            "lot of",
            "lots of",
            "ton",
            "tons",
            "heap",
            "heaps",
            "buttload",
            "butt-load",
            "multiplying",
            "endless",
            "countless",
        ],
    },
    CueRule {
        attr: CueAttr::Food,
        value: "FEAST",
        phrases: &[
            "feast",
            "banquet",
            "abundant",
            "bountiful",
            "plentiful",
            "plenty",
            "more apples",
            "extra apples",
            "rich",
        ],
    },
    CueRule {
        attr: CueAttr::Food,
        value: "SINGLE",
        phrases: &[
            "single",
            "lone",
            "one apple",
            "only one",
            "just one",
            "scarce",
            "rare",
            "solitary",
        ],
    },
    // ---- atmosphere (cosmetic weather/mood; negations + specific compounds
    // first: "snowstorm" before "storm", "lava rain" before "rain",
    // "wet fog"/"eerie" before "fog") ----
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "CLEAR",
        phrases: &["clear skies", "clear sky", "no weather", "no fog", "no rain", "no snow", "calm skies"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "HURRICANE",
        phrases: &["hurricane", "cyclone", "typhoon"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "SNOWSTORM",
        phrases: &["snowstorm", "snow storm", "blizzard"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "LAVARAIN",
        phrases: &["lava rain", "lava rocks", "rock rain", "rocks from the sky", "falling rocks"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "METEORS",
        phrases: &["meteor shower", "meteor", "shooting star"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "EMBERFALL",
        phrases: &["calm volcano", "ember fall", "floating embers", "drifting embers", "embers"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "WETFOG",
        phrases: &["wet fog", "damp fog", "misty rain"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "EERIE",
        phrases: &["silent hill", "silent-hill", "eerie", "creepy", "haunted"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "FOG",
        phrases: &["fog", "mist", "haze"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "STORM",
        phrases: &["storm", "thunder", "lightning"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "RAIN",
        phrases: &["rain", "drizzle", "shower", "downpour", "monsoon"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "SNOW",
        phrases: &["snow", "snowing", "snowfall", "first snow"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "PETALS",
        phrases: &["petals", "flowery", "flower field", "flower", "blossom"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "FIREFLIES",
        phrases: &["fireflies", "firefly", "fire fly"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "AURORA",
        phrases: &["aurora", "northern lights", "southern lights"],
    },
    CueRule {
        attr: CueAttr::Atmosphere,
        value: "ASHFALL",
        phrases: &["ashfall", "ash fall", "falling ash", "ash cloud", "volcanic ash"],
    },
    // ---- scene (background dressing around the board) ----
    CueRule {
        attr: CueAttr::Scene,
        value: "SPACE",
        phrases: &["deep space", "galaxy", "cosmic", "interstellar", "starship", "spaceship", "space"],
    },
    CueRule {
        attr: CueAttr::Scene,
        value: "OCEAN",
        phrases: &["ocean", "underwater", "beach", "reef", "lagoon", "open sea", "seaside", "island"],
    },
    CueRule {
        attr: CueAttr::Scene,
        value: "CANYON",
        phrases: &["grand canyon", "canyon", "mesa", "badlands"],
    },
    CueRule {
        attr: CueAttr::Scene,
        value: "DESERT",
        phrases: &["desert", "sahara", "dunes"],
    },
    CueRule {
        attr: CueAttr::Scene,
        value: "CITY",
        phrases: &["downtown", "skyscraper", "city", "urban", "metro"],
    },
    CueRule {
        attr: CueAttr::Scene,
        value: "FOREST",
        phrases: &["forest", "jungle", "woods", "grove"],
    },
    CueRule {
        attr: CueAttr::Scene,
        value: "MOUNTAIN",
        phrases: &["mountain", "alps", "peaks", "summit", "highlands"],
    },
    CueRule {
        attr: CueAttr::Scene,
        value: "PLAZA",
        phrases: &["plaza", "town square", "courtyard"],
    },
    // ---- clouds (WMO genera; compound names must precede their parts:
    // "altocumulus" contains "cumulus", "altostratus" contains "stratus",
    // "cumulonimbus" contains "nimbus") ----
    CueRule {
        attr: CueAttr::Clouds,
        value: "NONE",
        phrases: &["no clouds", "cloudless", "clear sky"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "CUMULONIMBUS",
        phrases: &["cumulonimbus", "thunderhead", "thunder cloud", "storm cloud"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "NIMBOSTRATUS",
        phrases: &["nimbostratus", "nimbus"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "CIRROCUMULUS",
        phrases: &["cirrocumulus", "mackerel sky"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "CIRROSTRATUS",
        phrases: &["cirrostratus", "halo clouds"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "ALTOCUMULUS",
        phrases: &["altocumulus"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "ALTOSTRATUS",
        phrases: &["altostratus"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "STRATOCUMULUS",
        phrases: &["stratocumulus"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "STRATUS",
        phrases: &["stratus", "overcast"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "CIRRUS",
        phrases: &["cirrus", "mare's tails", "mares tails"],
    },
    CueRule {
        attr: CueAttr::Clouds,
        value: "CUMULUS",
        phrases: &["cumulus", "clouds", "cloudy", "puffy clouds"],
    },
    // ---- time of day (specific compounds first: "midnight" before "night";
    // "golden hour" only — never bare "golden" so "golden apples" stays food) ----
    CueRule {
        attr: CueAttr::TimeOfDay,
        value: "MIDNIGHT",
        phrases: &["midnight", "middle of the night"],
    },
    CueRule {
        attr: CueAttr::TimeOfDay,
        value: "DAWN",
        phrases: &["sunrise", "daybreak", "dawn", "early morning", "morning"],
    },
    CueRule {
        attr: CueAttr::TimeOfDay,
        value: "GOLDEN",
        phrases: &["golden hour", "magic hour"],
    },
    CueRule {
        attr: CueAttr::TimeOfDay,
        value: "TWILIGHT",
        phrases: &["twilight", "sunset", "dusk", "evening"],
    },
    CueRule {
        attr: CueAttr::TimeOfDay,
        value: "BLUE",
        phrases: &["blue hour"],
    },
    CueRule {
        attr: CueAttr::TimeOfDay,
        value: "NIGHT",
        phrases: &["nighttime", "after dark", "night"],
    },
    CueRule {
        attr: CueAttr::TimeOfDay,
        value: "DAY",
        phrases: &["daytime", "noon", "bright day", "sunny day", "sunny"],
    },
];

/// Scan plain-language text for world cues.
///
/// Returns `(patch, hits)`:
/// - `patch` — one `(attribute, value)` pair per attribute that matched
///   (first rule wins, same as the JS layer);
/// - `hits` — the lowercased matched *values* ("turbo", "maze", …) for the
///   "heard: …" chips under the editor.
pub fn heard_cues(text: &str) -> (Vec<(CueAttr, &'static str)>, Vec<String>) {
    let lowered = text.to_lowercase();
    let mut patch: Vec<(CueAttr, &'static str)> = Vec::new();
    let mut hits: Vec<String> = Vec::new();
    for rule in CUES {
        if patch.iter().any(|(a, _)| *a == rule.attr) {
            continue; // attribute already claimed by an earlier rule
        }
        if rule.phrases.iter().any(|p| lowered.contains(p)) {
            patch.push((rule.attr, rule.value));
            hits.push(rule.value.to_lowercase());
        }
    }
    (patch, hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negation_beats_positive_speed() {
        let (patch, _) = heard_cues("not so fast, ease off");
        assert!(patch.contains(&(CueAttr::Speed, "SLOW")));
        assert!(!patch.contains(&(CueAttr::Speed, "TURBO")));
    }

    #[test]
    fn no_portals_reads_solid_not_wrap() {
        let (patch, _) = heard_cues("no portals please");
        assert!(patch.contains(&(CueAttr::Walls, "SOLID")));
    }

    #[test]
    fn curated_prompts_produce_expected_cues() {
        // The four built-in vibe buttons, checked against the JS behaviour.
        let (p1, h1) = heard_cues("cyberpunk neon turbo with a feast of apples and wrap walls");
        assert!(p1.contains(&(CueAttr::Speed, "TURBO")));
        assert!(p1.contains(&(CueAttr::Theme, "CYBER")));
        assert!(p1.contains(&(CueAttr::Food, "FEAST")));
        assert!(p1.contains(&(CueAttr::Walls, "WRAP")));
        assert!(h1.iter().any(|h| h == "turbo"));

        let (p2, _) = heard_cues("slow peaceful garden with rock obstacles and single apple");
        assert!(p2.contains(&(CueAttr::Speed, "SLOW")));
        assert!(p2.contains(&(CueAttr::Theme, "GARDEN")));
        // "rock obstacles" matches no MAZE phrase (JS regex needs "rocky"/"pillars"/...),
        // so the obstacle attribute is left to the neural director — same as JS.
        assert!(!p2.iter().any(|(a, _)| *a == CueAttr::Obstacles));
        assert!(p2.contains(&(CueAttr::Food, "SINGLE")));

        let (p3, _) = heard_cues("volcano lava maze with solid walls and turbo speed");
        assert!(p3.contains(&(CueAttr::Theme, "VOLCANO")));
        assert!(p3.contains(&(CueAttr::Walls, "SOLID")));
        assert!(p3.contains(&(CueAttr::Speed, "TURBO")));
        assert!(p3.contains(&(CueAttr::Obstacles, "MAZE")));

        let (p4, _) = heard_cues("matrix hacker terminal with food frenzy and portal wrap edges");
        assert!(p4.contains(&(CueAttr::Theme, "MATRIX")));
        assert!(p4.contains(&(CueAttr::Food, "FRENZY")));
        assert!(p4.contains(&(CueAttr::Walls, "WRAP")));
    }

    #[test]
    fn no_cues_in_random_text() {
        let (patch, hits) = heard_cues("the quick brown fox jumps over the lazy dog");
        assert!(patch.is_empty());
        assert!(hits.is_empty());
    }

    #[test]
    fn holiday_theme_beats_generic_words() {
        let (p, _) = heard_cues("cozy christmas village at dusk with falling snow and a feast of golden apples");
        assert!(p.contains(&(CueAttr::Theme, "CHRISTMAS")));
        assert!(p.contains(&(CueAttr::Atmosphere, "SNOW")));
        assert!(p.contains(&(CueAttr::Food, "FEAST")));
        // exactly one time: "dusk" -> TWILIGHT; "golden apples" must NOT be golden hour
        let times: Vec<&str> = p.iter().filter(|(a, _)| *a == CueAttr::TimeOfDay).map(|(_, v)| *v).collect();
        assert_eq!(times, vec!["TWILIGHT"]);
    }

    #[test]
    fn atmosphere_specificity() {
        let (p, _) = heard_cues("arctic midnight snowstorm under a silent-hill fog");
        assert!(p.contains(&(CueAttr::Theme, "ARCTIC")));
        assert!(p.contains(&(CueAttr::Atmosphere, "SNOWSTORM")));
        assert!(p.contains(&(CueAttr::TimeOfDay, "MIDNIGHT")));

        let (p2, _) = heard_cues("eerie fog rolling over the board");
        assert!(p2.contains(&(CueAttr::Atmosphere, "EERIE")));

        let (p3, _) = heard_cues("wet fog and drizzle");
        assert!(p3.contains(&(CueAttr::Atmosphere, "WETFOG")));
    }

    #[test]
    fn cloud_compounds_resolve_before_parts() {
        for (text, want) in [
            ("altocumulus sheep", "ALTOCUMULUS"),
            ("cirrostratus halo", "CIRROSTRATUS"),
            ("stratocumulus casting", "STRATOCUMULUS"),
            ("nimbostratus drizzle", "NIMBOSTRATUS"),
            ("a cumulonimbus tower", "CUMULONIMBUS"),
            ("wispy cirrus", "CIRRUS"),
            ("puffy cumulus", "CUMULUS"),
            ("no clouds today", "NONE"),
        ] {
            let (p, _) = heard_cues(text);
            let got: Vec<&str> = p.iter().filter(|(a, _)| *a == CueAttr::Clouds).map(|(_, v)| *v).collect();
            assert_eq!(got, vec![want], "for {text:?}");
        }
    }

    #[test]
    fn scenes_and_times() {
        let (p, _) = heard_cues("deep space galaxy with a midnight sky");
        assert!(p.contains(&(CueAttr::Scene, "SPACE")));
        assert!(p.contains(&(CueAttr::TimeOfDay, "MIDNIGHT")));

        let (p2, _) = heard_cues("golden hour over the grand canyon");
        assert!(p2.contains(&(CueAttr::Scene, "CANYON")));
        assert!(p2.contains(&(CueAttr::TimeOfDay, "GOLDEN")));

        let (p3, _) = heard_cues("sunny day at the beach");
        assert!(p3.contains(&(CueAttr::Scene, "OCEAN")));
        assert!(p3.contains(&(CueAttr::TimeOfDay, "DAY")));
    }
}