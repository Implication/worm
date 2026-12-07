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
}