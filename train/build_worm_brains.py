#!/usr/bin/env python3
"""Worm Lab neural director trainer — world-catalog vocabulary (issue: catalog).

Retrains the environment director MLP behind POST /api/director for the
data-driven world catalog: the theme head grew 4 -> 16 values and four brand
new cosmetic axes joined (atmosphere, scene, clouds, time of day).

Contract
--------
- Featurizer (FROZEN, mirrors src/brains.rs::featurize_env): FNV-1a word bag
  into 128 dims, L2-normalized. New vocabulary needs NO code change — only
  corpus exposure — but the 128-bucket space collides, so the corpus is
  built to be collision-aware (see below).
- Director MLP: 128 -> HIDDEN ReLU -> 68 logits, sliced into 9 heads:
    speed(3) theme(16) walls(2) obstacles(2) food(3)
    atmosphere(16) scene(8) clouds(11) time(7)
  Head order + value strings match src/lib.rs HEADS and the renderer's
  world_axis! enums (renderer/src/game.rs) exactly; the client (net.rs)
  parses these keys.
- Oracle semantics: the renderer applies its deterministic cue layer
  (renderer/src/cues.rs) locally first, then refines with the server
  director patch (renderer/src/app.rs). The director oracle is therefore
  cue-consistent: labels come from a 1:1 Python port of the CUES table
  (below), validated at build time against the renderer's own test
  expectations. A director that contradicted the cue layer would visibly
  override correct local matches.

Corpus
------
Hand-written fixed entries (the 8 frozen v1 curated prompts with their exact
old-5-axis expectations, the catalog brief's example sentences, the UI vibe
buttons, ~70 natural multi-axis combos) plus generated coverage: every cue
phrase of every head value embedded in template sentences.

Hash-collision handling: with only 128 buckets, two phrases of DIFFERENT
values on the SAME axis can hash to the identical feature bag — identical
input vector, conflicting labels, mathematically unlearnable. The builder
(a) selects phrases per axis so no two different values claim the same bag
signature, and (b) adds entries incrementally, dropping any sentence whose
bag would conflict with an already-added entry's labels on any axis. The
audit re-checks the final corpus: zero impossible pairs, every head value
covered by >= 3 entries.

Artifacts
---------
- src/weights_director.rs  (generated; the frozen autopilot in src/weights.rs
  is never touched by this script)
- train/baselines.md       (metrics + reproduce commands)

Usage
-----
  python3 train/build_worm_brains.py --train          # retrain + regenerate
  python3 train/build_worm_brains.py --verify         # check committed weights
  python3 train/build_worm_brains.py --train --verify # train, then verify

Stdlib only. Deterministic for a fixed seed.
"""
import argparse
import math
import random
import re
import struct
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

# --------------------------------------------------------------- featurizer

# Mirrors src/brains.rs::featurize_env exactly (FNV-1a, basis 2166136261,
# prime 16777619, bucket = h & 127, A-Z lowercased by +32, word chars
# [a-z0-9], any other byte ends a word, trailing word flushed, L2 norm with
# +1e-6 inside the sqrt). Parity is re-checked by the Rust harness in
# train/baselines.md's reproduce steps.


def f32(x: float) -> float:
    """Round to IEEE-754 single precision (matches the Rust f32 weights)."""
    return struct.unpack("f", struct.pack("f", x))[0]


def featurize(text: str):
    x = [0.0] * 128
    h = 2166136261
    in_word = False
    for ch in text.encode():
        b = ch + 32 if 65 <= ch <= 90 else ch
        if (97 <= b <= 122) or (48 <= b <= 57):
            if not in_word:
                h = 2166136261
                in_word = True
            h = ((h ^ b) * 16777619) & 0xFFFFFFFF
        elif in_word:
            x[h & 127] += 1.0
            in_word = False
    if in_word:
        x[h & 127] += 1.0
    norm = math.sqrt(sum(v * v for v in x) + 1e-6)
    return [v / norm for v in x]


# ------------------------------------------------------------- head contract

AXES = ["speed", "theme", "walls", "obstacles", "food",
        "atmosphere", "scene", "clouds", "time"]
# Value strings are the world_axis! `as_str` outputs in renderer/src/game.rs
# (read-only cross-checked against that file at build time) and the keys the
# client's net.rs DirectorPatch parses.
VALUES = {
    "speed": ["SLOW", "NORMAL", "TURBO"],
    "theme": ["CYBER", "MATRIX", "GARDEN", "VOLCANO", "ARCTIC", "DUSK", "CHRISTMAS",
              "HALLOWEEN", "THANKSGIVING", "NEWYEAR", "VALENTINE", "STPATRICK", "EASTER",
              "JULY4", "LUNAR", "DIWALI"],
    "walls": ["SOLID", "WRAP"],
    "obstacles": ["CLEAR", "MAZE"],
    "food": ["SINGLE", "FEAST", "FRENZY"],
    "atmosphere": ["CLEAR", "RAIN", "STORM", "HURRICANE", "FOG", "WETFOG", "EERIE", "SNOW",
                   "SNOWSTORM", "LAVARAIN", "EMBERFALL", "PETALS", "FIREFLIES", "AURORA",
                   "METEORS", "ASHFALL"],
    "scene": ["PLAZA", "CITY", "CANYON", "DESERT", "OCEAN", "SPACE", "FOREST", "MOUNTAIN"],
    "clouds": ["NONE", "CIRRUS", "CIRROCUMULUS", "CIRROSTRATUS", "ALTOCUMULUS", "ALTOSTRATUS",
               "NIMBOSTRATUS", "CUMULUS", "STRATUS", "STRATOCUMULUS", "CUMULONIMBUS"],
    "time": ["DAWN", "DAY", "GOLDEN", "TWILIGHT", "NIGHT", "MIDNIGHT", "BLUE"],
}
SLICES = []
_off = 0
for _a in AXES:
    _n = len(VALUES[_a])
    SLICES.append((_off, _off + _n))
    _off += _n
NLOGITS = _off  # 68
HIDDEN = 32

# ------------------------------------------------------- cue-table (oracle)
# Transcribed 1:1 from renderer/src/cues.rs (read-only). Ordered; first match
# wins per attribute. Used ONLY to label the oracle corpus so the neural
# director stays consistent with the renderer's deterministic cue layer.

CUES = [
    # speed (negations first so "not so fast" reads SLOW, not TURBO)
    ("speed", "SLOW", ["no turbo", "not fast", "not so fast", "dont turbo", "don't turbo",
                       "dont go turbo", "don't go turbo", "ease off", "slow it down",
                       "slower it down", "slowing it down", "cut the speed"]),
    ("speed", "TURBO", ["turbo", "hyper", "zoom", "blazing", "rapid", "speedup", "speed up",
                        "faster", "quicker", "full speed", "full throttle", "floor it",
                        "gas it", "max speed", "maximum speed", "warp"]),
    ("speed", "SLOW", ["slow", "zen", "calm", "chill", "leisurely", "snail", "relaxed",
                       "slower", "low speed", "lower speed", "turtle", "meditat", "serene"]),
    ("speed", "NORMAL", ["normal", "normally", "default", "medium", "steady", "balanced",
                         "standard", "middle"]),
    # theme (LUNAR before NEWYEAR: "lunar new year" contains "new year";
    # DUSK last so specific holidays win)
    ("theme", "CYBER", ["cyber", "neon", "synth", "retrowave", "retro wave", "vaporwave",
                        "vapor wave", "electric", "nightcity", "night city", "futuristic",
                        "futurlistic", "80s", "80", "arcade", "glow"]),
    ("theme", "MATRIX", ["matrix", "hacker", "terminal", "green code", "green rain",
                         "green screen", "code rain", "coderain", "mainframe", "glitch",
                         "digits", "binary"]),
    ("theme", "GARDEN", ["garden", "floral", "meadow", "pastoral", "bloom", "spring",
                         "botanic", "countryside", "farm", "picnic", "pollen", "blossom"]),
    ("theme", "VOLCANO", ["volcano", "lava", "magma", "inferno", "fire", "molten", "ember",
                          "ash", "hellscape", "fiery", "burning", "blaze"]),
    ("theme", "LUNAR", ["lunar new year", "chinese new year", "lunar", "red envelope",
                        "lantern festival"]),
    ("theme", "JULY4", ["fourth of july", "july fourth", "july 4", "independence day",
                        "fireworks"]),
    ("theme", "STPATRICK", ["st patrick", "st. patrick", "stpats", "shamrock", "leprechaun",
                            "irish"]),
    ("theme", "THANKSGIVING", ["thanksgiving", "turkey day", "turkey", "harvest feast",
                               "pilgrim"]),
    ("theme", "CHRISTMAS", ["christmas", "xmas", "santa", "noel", "yule", "winter holiday",
                            "holiday"]),
    ("theme", "HALLOWEEN", ["halloween", "spooky", "horror", "pumpkin", "jack o lantern",
                            "haunted house"]),
    ("theme", "VALENTINE", ["valentine", "valentines", "cupid", "love", "hearts"]),
    ("theme", "EASTER", ["easter", "bunny", "easter egg", "pastel"]),
    ("theme", "NEWYEAR", ["new year", "new years", "nye", "countdown", "champagne"]),
    ("theme", "DIWALI", ["diwali", "deepavali", "festival of lights", "diya"]),
    ("theme", "ARCTIC", ["arctic", "frozen", "glacier", "polar", "ice world", "snowland"]),
    ("theme", "DUSK", ["dusk", "twilight"]),
    # walls (negations first so "no portals" reads SOLID, not WRAP)
    ("walls", "SOLID", ["no portal", "no portals", "no wrap", "dont wrap", "don't wrap",
                        "solid wall", "solid walls", "closed walls", "closed arena",
                        "hard wall", "hard walls", "walled", "fenced", "bounded", "crash"]),
    ("walls", "WRAP", ["wrap", "portal", "edgeless", "infinite", "wraparound", "ghost wall",
                       "ghost walls", "pass through", "through the walls"]),
    # obstacles (negations first so "no obstacles" reads CLEAR, not MAZE)
    ("obstacles", "CLEAR", ["no rocks", "no obstacles", "no hazards", "no traps",
                            "without rocks", "without obstacles", "without hazards",
                            "without traps", "obstacle-free", "obstacle free", "free of"]),
    ("obstacles", "MAZE", ["maze", "labyrinth", "rocky", "pillars", "hazards", "traps",
                           "minefield", "gauntlet", "dodge", "spikes", "danger"]),
    ("obstacles", "CLEAR", ["clear", "open", "empty", "blank", "clean", "safe", "unguarded"]),
    # food (negations first so "no apples" reads SINGLE)
    ("food", "SINGLE", ["no apples", "zero apples", "without apples"]),
    ("food", "FRENZY", ["frenzy", "swarm", "lot of", "lots of", "ton", "tons", "heap",
                        "heaps", "buttload", "butt-load", "multiplying", "endless",
                        "countless"]),
    ("food", "FEAST", ["feast", "banquet", "abundant", "bountiful", "plentiful", "plenty",
                       "more apples", "extra apples", "rich"]),
    ("food", "SINGLE", ["single", "lone", "one apple", "only one", "just one", "scarce",
                        "rare", "solitary"]),
    # atmosphere (negations + specific compounds first: "snowstorm" before
    # "storm", "lava rain" before "rain", "wet fog"/"eerie" before "fog")
    ("atmosphere", "CLEAR", ["clear skies", "clear sky", "no weather", "no fog", "no rain",
                             "no snow", "calm skies"]),
    ("atmosphere", "HURRICANE", ["hurricane", "cyclone", "typhoon"]),
    ("atmosphere", "SNOWSTORM", ["snowstorm", "snow storm", "blizzard"]),
    ("atmosphere", "LAVARAIN", ["lava rain", "lava rocks", "rock rain", "rocks from the sky",
                                "falling rocks"]),
    ("atmosphere", "METEORS", ["meteor shower", "meteor", "shooting star"]),
    ("atmosphere", "EMBERFALL", ["calm volcano", "ember fall", "floating embers",
                                 "drifting embers", "embers"]),
    ("atmosphere", "WETFOG", ["wet fog", "damp fog", "misty rain"]),
    ("atmosphere", "EERIE", ["silent hill", "silent-hill", "eerie", "creepy", "haunted"]),
    ("atmosphere", "FOG", ["fog", "mist", "haze"]),
    ("atmosphere", "STORM", ["storm", "thunder", "lightning"]),
    ("atmosphere", "RAIN", ["rain", "drizzle", "shower", "downpour", "monsoon"]),
    ("atmosphere", "SNOW", ["snow", "snowing", "snowfall", "first snow"]),
    ("atmosphere", "PETALS", ["petals", "flowery", "flower field", "flower", "blossom"]),
    ("atmosphere", "FIREFLIES", ["fireflies", "firefly", "fire fly"]),
    ("atmosphere", "AURORA", ["aurora", "northern lights", "southern lights"]),
    ("atmosphere", "ASHFALL", ["ashfall", "ash fall", "falling ash", "ash cloud",
                               "volcanic ash"]),
    # scene
    ("scene", "SPACE", ["deep space", "galaxy", "cosmic", "interstellar", "starship",
                        "spaceship", "space"]),
    ("scene", "OCEAN", ["ocean", "underwater", "beach", "reef", "lagoon", "open sea",
                        "seaside", "island"]),
    ("scene", "CANYON", ["grand canyon", "canyon", "mesa", "badlands"]),
    ("scene", "DESERT", ["desert", "sahara", "dunes"]),
    ("scene", "CITY", ["downtown", "skyscraper", "city", "urban", "metro"]),
    ("scene", "FOREST", ["forest", "jungle", "woods", "grove"]),
    ("scene", "MOUNTAIN", ["mountain", "alps", "peaks", "summit", "highlands"]),
    ("scene", "PLAZA", ["plaza", "town square", "courtyard"]),
    # clouds (WMO genera; compound names precede their parts: "altocumulus"
    # contains "cumulus", "altostratus" contains "stratus", "cumulonimbus"
    # contains "nimbus")
    ("clouds", "NONE", ["no clouds", "cloudless", "clear sky"]),
    ("clouds", "CUMULONIMBUS", ["cumulonimbus", "thunderhead", "thunder cloud",
                                "storm cloud"]),
    ("clouds", "NIMBOSTRATUS", ["nimbostratus", "nimbus"]),
    ("clouds", "CIRROCUMULUS", ["cirrocumulus", "mackerel sky"]),
    ("clouds", "CIRROSTRATUS", ["cirrostratus", "halo clouds"]),
    ("clouds", "ALTOCUMULUS", ["altocumulus"]),
    ("clouds", "ALTOSTRATUS", ["altostratus"]),
    ("clouds", "STRATOCUMULUS", ["stratocumulus"]),
    ("clouds", "STRATUS", ["stratus", "overcast"]),
    ("clouds", "CIRRUS", ["cirrus", "mare's tails", "mares tails"]),
    ("clouds", "CUMULUS", ["cumulus", "clouds", "cloudy", "puffy clouds"]),
    # time of day (compounds first: "midnight" before "night"; "golden hour"
    # only — never bare "golden" so "golden apples" stays food)
    ("time", "MIDNIGHT", ["midnight", "middle of the night"]),
    ("time", "DAWN", ["sunrise", "daybreak", "dawn", "early morning", "morning"]),
    ("time", "GOLDEN", ["golden hour", "magic hour"]),
    ("time", "TWILIGHT", ["twilight", "sunset", "dusk", "evening"]),
    ("time", "BLUE", ["blue hour"]),
    ("time", "NIGHT", ["nighttime", "after dark", "night"]),
    ("time", "DAY", ["daytime", "noon", "bright day", "sunny day", "sunny"]),
]


def cue_labels(text: str):
    """Port of cues.rs::heard_cues: first-match-wins per attribute."""
    lowered = text.lower()
    patch = {}
    for attr, value, phrases in CUES:
        if attr in patch:
            continue
        if any(p in lowered for p in phrases):
            patch[attr] = value
    return patch


def check_cue_port() -> None:
    """Validate the port against renderer/src/cues.rs's own test expectations."""
    def expect(text, **kw):
        got = cue_labels(text)
        for k, v in kw.items():
            assert got.get(k) == v, f"cue port drift: {text!r} {k} want {v} got {got.get(k)}"

    expect("not so fast, ease off", speed="SLOW")
    expect("no portals please", walls="SOLID")
    expect("cyberpunk neon turbo with a feast of apples and wrap walls",
           speed="TURBO", theme="CYBER", food="FEAST", walls="WRAP")
    expect("slow peaceful garden with rock obstacles and single apple",
           speed="SLOW", theme="GARDEN", food="SINGLE")
    assert "obstacles" not in cue_labels(
        "slow peaceful garden with rock obstacles and single apple")
    expect("volcano lava maze with solid walls and turbo speed",
           theme="VOLCANO", walls="SOLID", speed="TURBO", obstacles="MAZE")
    expect("matrix hacker terminal with food frenzy and portal wrap edges",
           theme="MATRIX", food="FRENZY", walls="WRAP")
    assert cue_labels("the quick brown fox jumps over the lazy dog") == {}
    p = cue_labels("cozy christmas village at dusk with falling snow and a feast of golden apples")
    assert p.get("theme") == "CHRISTMAS" and p.get("atmosphere") == "SNOW" and p.get("food") == "FEAST"
    assert [v for k, v in p.items() if k == "time"] == ["TWILIGHT"], p
    p = cue_labels("arctic midnight snowstorm under a silent-hill fog")
    assert p.get("theme") == "ARCTIC" and p.get("atmosphere") == "SNOWSTORM" and p.get("time") == "MIDNIGHT", p
    expect("eerie fog rolling over the board", atmosphere="EERIE")
    expect("wet fog and drizzle", atmosphere="WETFOG")
    for text, want in [("altocumulus sheep", "ALTOCUMULUS"), ("cirrostratus halo", "CIRROSTRATUS"),
                       ("stratocumulus casting", "STRATOCUMULUS"), ("nimbostratus drizzle", "NIMBOSTRATUS"),
                       ("a cumulonimbus tower", "CUMULONIMBUS"), ("wispy cirrus", "CIRRUS"),
                       ("puffy cumulus", "CUMULUS"), ("no clouds today", "NONE")]:
        assert cue_labels(text).get("clouds") == want, (text, cue_labels(text))
    p = cue_labels("deep space galaxy with a midnight sky")
    assert p.get("scene") == "SPACE" and p.get("time") == "MIDNIGHT", p
    p = cue_labels("golden hour over the grand canyon")
    assert p.get("scene") == "CANYON" and p.get("time") == "GOLDEN", p
    p = cue_labels("sunny day at the beach")
    assert p.get("scene") == "OCEAN" and p.get("time") == "DAY", p


def check_values_vs_game_rs() -> None:
    """Every head value string must appear verbatim in renderer/src/game.rs
    (read-only cross-check; the client parses these exact strings)."""
    path = REPO / "renderer" / "src" / "game.rs"
    if not path.exists():
        print("WARN: renderer/src/game.rs not found; skipping value cross-check")
        return
    src = path.read_text()
    missing = [f"{a}={v}" for a in AXES for v in VALUES[a] if f'"{v}"' not in src]
    if missing:
        raise SystemExit(f"head values not found in game.rs (contract drift): {missing}")


# ------------------------------------------------------------- fixed corpus

# The 8 frozen v1 curated prompts (src/lib.rs CURATED) with their exact
# old-5-axis expectations — the no-regression contract. Labels are the v1
# director's outputs, which intentionally go beyond the cue layer in places
# ("rock obstacles" -> MAZE, "open flat board" -> WRAP walls, ...).
CURATED = [
    ("cyberpunk neon turbo with a feast of apples and wrap walls",
     {"speed": "TURBO", "theme": "CYBER", "walls": "WRAP", "obstacles": "CLEAR", "food": "FEAST"}),
    ("slow peaceful garden with rock obstacles and single apple",
     {"speed": "SLOW", "theme": "GARDEN", "walls": "SOLID", "obstacles": "MAZE", "food": "SINGLE"}),
    ("volcano lava maze with solid walls and turbo speed",
     {"speed": "TURBO", "theme": "VOLCANO", "walls": "SOLID", "obstacles": "MAZE", "food": "SINGLE"}),
    ("matrix hacker terminal with food frenzy and portal wrap edges",
     {"speed": "NORMAL", "theme": "MATRIX", "walls": "WRAP", "obstacles": "CLEAR", "food": "FRENZY"}),
    ("make it super fast neon arcade with tons of apples and no walls",
     {"speed": "TURBO", "theme": "CYBER", "walls": "WRAP", "obstacles": "CLEAR", "food": "FRENZY"}),
    ("calm zen nature forest with open flat board and one apple",
     {"speed": "SLOW", "theme": "GARDEN", "walls": "WRAP", "obstacles": "CLEAR", "food": "SINGLE"}),
    ("fire inferno dungeon with barriers and rapid overdrive",
     {"speed": "TURBO", "theme": "VOLCANO", "walls": "SOLID", "obstacles": "MAZE", "food": "FEAST"}),
    ("retro green code mode steady speed classic",
     {"speed": "NORMAL", "theme": "MATRIX", "walls": "SOLID", "obstacles": "CLEAR", "food": "SINGLE"}),
]

# Catalog-brief example sentences and their expected patches (partial labels:
# only the axes the sentence expresses are supervised).
TASK = [
    ("cozy christmas village at dusk with falling snow",
     {"theme": "CHRISTMAS", "time": "TWILIGHT", "atmosphere": "SNOW"}),
    ("spooky halloween pumpkin patch", {"theme": "HALLOWEEN"}),
    ("arctic midnight snowstorm beneath the northern lights",
     {"theme": "ARCTIC", "time": "MIDNIGHT", "atmosphere": "SNOWSTORM"}),
    ("deep space galaxy at midnight with a meteor shower",
     {"scene": "SPACE", "time": "MIDNIGHT", "atmosphere": "METEORS"}),
    ("hurricane winds", {"atmosphere": "HURRICANE"}),
    ("calm volcano with floating embers", {"theme": "VOLCANO", "atmosphere": "EMBERFALL"}),
    ("wet fog and drizzle", {"atmosphere": "WETFOG"}),
    ("eerie silent-hill fog", {"atmosphere": "EERIE"}),
    ("grand canyon at golden hour", {"scene": "CANYON", "time": "GOLDEN"}),
    ("altocumulus sheep", {"clouds": "ALTOCUMULUS"}),
    ("no clouds, clear sky", {"clouds": "NONE"}),
    ("sunny day at the beach", {"scene": "OCEAN", "time": "DAY"}),
]

# The UI vibe buttons (ui/index.html data-prompt attributes), cue-labelled.
VIBE = [
    "arctic frozen tundra with snow drifts and a lone frost berry",
    "dusk sunset twilight with golden stars and a bountiful feast",
]

# v3 curated: nine-axis compound prompts, every head cue-expressed, so the
# selftest can carry full 9-index expectations. Cue-port labelled; the matching
# 9-index arrays live in src/lib.rs CURATED.
CURATED_V3 = [
    "calm cyber deep space at blue hour under the aurora with cloudless sky, solid walls, no obstacles and one apple",
    "slow dusk desert canyon at golden hour with clear skies, no clouds, wrap walls, open board and a feast of apples",
    "slow arctic ocean at midnight with snowstorm and cumulonimbus clouds, solid walls, maze hazards and a feast of apples",
    "steady ocean at dusk with drizzle, altostratus clouds, portal walls, no hazards and a feast of apples",
    "zen garden forest at dawn with petals, cirrus clouds, solid walls, no traps and a single apple",
    "turbo downtown at night with clear skies, fourth of july celebration, puffy cumulus clouds, wrap walls, rocky obstacles and tons of apples",
    "slow halloween haunted forest at midnight with eerie fog, no clouds, solid walls, maze hazards and a single apple",
    "turbo christmas plaza at dawn with falling snow, cirrus clouds, wrap walls, no obstacles and tons of apples",
]

# Miss-case fixes + encoded least-wrong preferences for axes the cue layer does
# not speak to. Hand labels: every cue-determined axis matches cue_labels exactly;
# the extras are deliberate defaults (desert/canyon -> CLEAR atmosphere + DUSK
# theme, aurora/snow -> ARCTIC theme, deep space -> CYBER theme, aurora -> BLUE).
PREFS = [
    ("snowstorm at midnight over the ocean with cumulonimbus clouds",
     {"atmosphere": "SNOWSTORM", "scene": "OCEAN", "clouds": "CUMULONIMBUS", "time": "MIDNIGHT", "theme": "ARCTIC"}),
    ("desert canyon at golden hour",
     {"scene": "CANYON", "time": "GOLDEN", "atmosphere": "CLEAR", "theme": "DUSK"}),
    ("floating in space under the aurora",
     {"atmosphere": "AURORA", "scene": "SPACE", "time": "BLUE", "theme": "ARCTIC"}),
    ("rain over the ocean at dusk",
     {"theme": "DUSK", "atmosphere": "RAIN", "scene": "OCEAN", "time": "TWILIGHT"}),
    ("snowstorm at midnight",
     {"atmosphere": "SNOWSTORM", "time": "MIDNIGHT", "theme": "ARCTIC"}),
    ("desert dunes at golden hour",
     {"scene": "DESERT", "time": "GOLDEN", "atmosphere": "CLEAR", "theme": "DUSK"}),
    ("sahara at sunset",
     {"scene": "DESERT", "time": "TWILIGHT", "atmosphere": "CLEAR", "theme": "DUSK"}),
    ("red rock canyon at noon",
     {"scene": "CANYON", "time": "DAY", "atmosphere": "CLEAR", "theme": "DUSK"}),
    ("canyon at dawn under a cloudless sky",
     {"scene": "CANYON", "time": "DAWN", "clouds": "NONE", "atmosphere": "CLEAR", "theme": "DUSK"}),
    ("aurora over the mountain peaks",
     {"atmosphere": "AURORA", "scene": "MOUNTAIN", "theme": "ARCTIC", "time": "BLUE"}),
    ("aurora over the ocean at blue hour",
     {"theme": "ARCTIC", "atmosphere": "AURORA", "scene": "OCEAN", "time": "BLUE"}),
    ("aurora over the mountains at midnight",
     {"theme": "ARCTIC", "atmosphere": "AURORA", "scene": "MOUNTAIN", "time": "MIDNIGHT"}),
    ("blizzard at night",
     {"atmosphere": "SNOWSTORM", "time": "NIGHT", "theme": "ARCTIC"}),
    ("snowfall over the plaza at midnight",
     {"atmosphere": "SNOW", "scene": "PLAZA", "time": "MIDNIGHT", "theme": "ARCTIC"}),
    ("starship crossing the galaxy at midnight",
     {"scene": "SPACE", "time": "MIDNIGHT", "theme": "CYBER"}),
]

# Hand-written natural sentences covering multi-axis combinations, negations,
# precedence traps ("snowstorm" beats "storm", "eerie" beats "fog", ...), and
# the single-phrase catalog values. Cue-port labelled.
COMBOS = [
    "snowstorm with lightning all night",
    "blizzard at midnight",
    "lava rain over the volcano",
    "lunar new year parade",
    "new year countdown party",
    "fourth of july parade",
    "st patrick's day shamrock",
    "thanksgiving turkey day harvest feast",
    "valentine's day hearts and love",
    "easter bunny pastel eggs",
    "diwali festival of lights",
    "frozen glacier polar ice world",
    "dusk falls over the board",
    "golden hour at the plaza",
    "blue hour before the summit",
    "sunrise over the ocean",
    "noon in the city",
    "magic hour in the desert",
    "nighttime in the mountains",
    "storm cloud on the horizon",
    "cirrus feathers at dawn",
    "puffy cumulus clouds over the sea",
    "overcast stratus deck",
    "nimbostratus rain",
    "cumulonimbus tower with thunder",
    "halo clouds around the moon",
    "mackerel sky at noon",
    "thunderhead anvil overhead",
    "misty rain on the boardwalk",
    "volcanic ash drifts down",
    "fireflies over the meadow at night",
    "aurora over the frozen peaks",
    "meteor shower over the deep space station",
    "hurricane winds and flying debris",
    "typhoon howling outside",
    "snowfall on the silent hill",
    "haunted house fog",
    "damp fog and drizzle",
    "first snow of the season",
    "monsoon downpour",
    "thunder and lightning all night",
    "petals in the wind",
    "cherry blossom garden",
    "firefly summer night",
    "southern lights over the island",
    "ash cloud over the city",
    "quiet plaza at midnight",
    "jungle grove at dawn",
    "mesa and badlands at golden hour",
    "urban metro at night",
    "seaside lagoon under a meteor shower",
    "desert dunes at noon",
    "snowland glacier at midnight",
    "wrapped ghost wall arena",
    "edgeless infinite portal board",
    "fenced bounded hard walls",
    "obstacle free safe board",
    "minefield gauntlet with spikes",
    "no rocks no hazards clear run",
    "countless multiplying apples",
    "scarce rare lone apple",
    "banquet of plentiful apples",
    "warp speed maximum throttle",
    "ease off and slow it down",
    "balanced standard medium pace",
    # extra coverage for single-phrase catalog values
    "altostratus veil at noon",
    "stratocumulus sheep at dusk",
    "blue hour over the plaza",
    "altostratus deck before the storm",
    "stratocumulus modanus at golden hour",
    "altocumulus waves at sunrise",
    "altocumulus castellanus at noon",
    # v3 expansion: full-catalog compound coverage (holidays, atmospheres,
    # scenes, cloud genera, times) + speed/walls/obstacles/food compounds.
    "cozy christmas village at dusk with falling snow and a feast of golden apples",
    "deep space galaxy at midnight with a meteor shower and cloudless sky",
    "christmas snowfall at the plaza", "halloween haunted forest at night",
    "thanksgiving harvest feast at dusk", "new year countdown at the city at midnight",
    "valentine hearts over the plaza at dawn", "st patrick shamrocks over the city",
    "easter pastel eggs at dawn", "july fourth celebration downtown at night",
    "lunar new year lanterns over the plaza", "diwali lights over the city at night",
    "christmas market at dusk with falling snow", "halloween pumpkins at midnight",
    "easter egg hunt at the plaza", "july fourth parade downtown at night",
    "lunar lanterns at dusk", "diwali rangoli over the plaza",
    "gentle rain over the forest at dawn", "thunderstorm over the city at night",
    "hurricane winds over the ocean", "thick fog over the canyon at dawn",
    "soft rain over the ocean", "eerie fog over the abandoned plaza",
    "soft snow over the mountain at dawn", "blizzard over the mountain pass at midnight",
    "floating embers over the volcano at dusk", "cherry blossom petals in the garden",
    "aurora over the ocean at midnight", "meteor shower over the desert at night",
    "volcanic ash over the city", "fog rolling over the forest at dawn",
    "snow flurries over the plaza", "ember fall over the mountain at dusk",
    "petals in the wind over the garden", "aurora borealis over the mountains",
    "meteors over the space station", "lava rain over the volcano at noon",
    "thunder and lightning over the ocean",
    "quiet plaza at dawn", "neon city at night", "red rock canyon at golden hour",
    "sahara dunes at noon", "waves over the ocean at sunset",
    "starship drifting past the galaxy at noon", "misty forest at dawn",
    "snowy peaks at midnight",
    "wispy cirrus over the ocean at dawn", "mackerel sky of cirrocumulus over the ocean",
    "cirrostratus halo over the city at night", "altocumulus sheep at golden hour",
    "altostratus veil over the city", "nimbostratus drizzle over the ocean",
    "puffy cumulus over the plaza at noon", "flat stratus deck at dusk",
    "stratocumulus waves over the mountain", "anvil cumulonimbus over the ocean",
    "cloudless sky over the desert", "stratus overcast at the plaza",
    "cirrus streaks at golden hour", "cumulonimbus anvil over the desert",
    "sunrise over the mountain", "bright day at the beach", "magic hour over the canyon",
    "twilight over the city", "night falls over the forest", "midnight oil over the plaza",
    "blue hour over the ocean", "dawn over the ocean with calm waves", "high noon at the plaza",
    "evening twilight over the canyon", "midnight in the forest", "blue hour at the space station",
    "cyberpunk neon plaza at night with a feast", "matrix green rain over the city",
    "garden of flowers at dawn with petals", "volcanic inferno at midnight",
    "arctic glacier at noon", "dusk synthwave over the city",
    "slow zen garden at dawn with petals and a single apple",
    "turbo cyberpunk city at night with tons of apples",
    "calm matrix terminal with no obstacles and one apple",
    "steady volcano maze with solid walls and a feast", "turbo arctic tundra with wrap walls",
    "leisurely ocean at dusk with portal edges and drizzle", "snail pace forest with no hazards",
    "hyper city at midnight with a frenzy of apples", "turtle garden with a clear board",
    "rapid space station with solid walls and no traps",
    "slow and steady garden with a single apple", "turbo maze with wrap edges and no obstacles",
    "calm ocean at dawn with one apple", "feast at the cyber city", "frenzy of apples in the matrix",
    "solid walls and a clear board in the volcano", "portal walls over the ocean at dusk",
    "maze of hazards in the forest at night", "open board at the plaza",
    "calm speed in the garden at dawn",
]

TEMPLATES = ["{p} please", "{p} today", "make it {p}", "{p} over the board",
             "{p} again", "set the world to {p}", "{p} and back", "{p} forever now"]


# ------------------------------------------------------- corpus construction

def phrase_sig(p: str):
    """Bucket-count multiset of a phrase's words (pre-normalization)."""
    counts = {}
    h = 2166136261
    in_word = False
    for ch in p.encode():
        b = ch + 32 if 65 <= ch <= 90 else ch
        if (97 <= b <= 122) or (48 <= b <= 57):
            if not in_word:
                h = 2166136261
                in_word = True
            h = ((h ^ b) * 16777619) & 0xFFFFFFFF
        elif in_word:
            counts[h & 127] = counts.get(h & 127, 0) + 1
            in_word = False
    if in_word:
        counts[h & 127] = counts.get(h & 127, 0) + 1
    return tuple(sorted(counts.items()))


def bag_key(text: str):
    x = featurize(text)
    return tuple(sorted((i, round(v, 9)) for i, v in enumerate(x) if v > 0))


def select_phrases(max_per_value=3):
    """Round-robin greedy per axis: skip a phrase whose bag signature is
    already claimed by a DIFFERENT value (same-value collisions are fine)."""
    by_value = {}
    for attr, value, phrases in CUES:
        for p in phrases:
            by_value.setdefault((attr, value), []).append(p)
    selected = {}
    used_sig = {a: {} for a in AXES}
    for _rank in range(max_per_value):
        for (attr, value), plist in sorted(by_value.items()):
            got = selected.get((attr, value), [])
            if len(got) >= max_per_value:
                continue
            for p in sorted(plist, key=lambda s: (len(s), s)):
                if p in got:
                    continue
                sig = phrase_sig(p)
                owner = used_sig[attr].get(sig)
                if owner is not None and owner != value:
                    continue
                got.append(p)
                used_sig[attr][sig] = value
                selected[(attr, value)] = got
                break
    return selected


def build_corpus(templates_per_phrase=5, max_per_value=3):
    """Fixed entries + generated coverage, collision-free by construction.

    Returns (entries, stats) where entries are (text, labels, kind, phrase).
    """
    entries = []
    seen = set()
    bag_labels = {}
    dropped = 0

    def try_add(text, labels, kind, phrase=None):
        nonlocal dropped
        if text in seen:
            return False
        labels = dict(labels)
        # Neutral default for an axis the sentence does not express: matches the
        # renderer's Env::default atmosphere (CLEAR), so a weather-less prompt no
        # longer free-associates SNOW/CHRISTMAS on the unexpressed atmosphere head.
        labels.setdefault("atmosphere", "CLEAR")
        key = bag_key(text)
        prev = bag_labels.get(key)
        if prev is not None:
            for a, v in labels.items():
                if prev.get(a) != v:
                    dropped += 1  # would be an impossible pair
                    return False
        if prev is None:
            bag_labels[key] = dict(labels)
        seen.add(text)
        entries.append((text, labels, kind, phrase))
        return True

    for text, labels in CURATED:
        try_add(text, labels, "curated")
    for text, labels in TASK:
        try_add(text, labels, "task")
    for text in VIBE:
        try_add(text, cue_labels(text), "vibe")
    for text in CURATED_V3:
        try_add(text, cue_labels(text), "curated3")
    for text, labels in PREFS:
        try_add(text, labels, "pref")
    for text in COMBOS:
        try_add(text, cue_labels(text), "combo")

    sel = select_phrases(max_per_value)
    ti = 0
    for (attr, value), plist in sorted(sel.items()):
        tpp = templates_per_phrase if len(plist) >= 2 else max(templates_per_phrase, 3)
        for p in plist:
            for k in range(tpp):
                t = TEMPLATES[(ti + k) % len(TEMPLATES)].format(p=p)
                ti += 1
                labels = cue_labels(t)
                if labels.get(attr) != value:
                    dropped += 1  # template context changed the intended cue
                    continue
                try_add(t, labels, "generated", phrase=p)
    stats = {
        "entries": len(entries),
        "generated": sum(1 for e in entries if e[2] == "generated"),
        "fixed": sum(1 for e in entries if e[2] != "generated"),
        "dropped": dropped,
        "phrases_selected": sum(len(v) for v in sel.values()),
    }
    return entries, stats


def audit(entries):
    """Coverage (>= 3 entries per head value) + zero impossible pairs."""
    problems = []
    counts = {}
    for text, labels, kind, _ in entries:
        for a, v in labels.items():
            counts[(a, v)] = counts.get((a, v), 0) + 1
    for a in AXES:
        for v in VALUES[a]:
            if counts.get((a, v), 0) < 3:
                problems.append(f"coverage: {a}={v} only {counts.get((a, v), 0)} entries")
    bags = {}
    for text, labels, kind, _ in entries:
        bags.setdefault(bag_key(text), []).append((text, labels))
    n_imp = 0
    for _key, group in bags.items():
        if len(group) < 2:
            continue
        for a in AXES:
            vals = {g[1].get(a) for g in group if a in g[1]}
            vals.discard(None)
            if len(vals) > 1:
                n_imp += 1
                problems.append(f"IMPOSSIBLE axis {a} wants {sorted(vals)}: "
                                + " | ".join(repr(g[0]) for g in group[:5]))
                break
    return problems, counts, n_imp


def stratified_split(entries, rng, hold_frac=0.25):
    """Phrase-stratified: every phrase keeps >= 1 template in train, the rest
    (up to hold_frac) go to holdout. Fixed entries always train."""
    train_idx, hold_idx = [], []
    by_phrase = {}
    for i, e in enumerate(entries):
        if e[2] == "generated":
            by_phrase.setdefault(e[3], []).append(i)
    for phrase, idxs in sorted(by_phrase.items()):
        idxs = list(idxs)
        rng.shuffle(idxs)
        n_hold = max(1, round(len(idxs) * hold_frac)) if len(idxs) >= 2 else 0
        hold_idx.extend(idxs[:n_hold])
        train_idx.extend(idxs[n_hold:])
    for i, e in enumerate(entries):
        if e[2] != "generated":
            train_idx.append(i)
    return train_idx, hold_idx


# ------------------------------------------------------------------ training

def make_features(entries):
    feats = []
    for text, labels, kind, _ in entries:
        x = featurize(text)
        nz = [(i, v) for i, v in enumerate(x) if v > 0.0]
        heads = []
        for axis, target in labels.items():
            ai = AXES.index(axis)
            a0, a1 = SLICES[ai]
            heads.append((a0, a1, VALUES[axis].index(target)))
        feats.append((nz, heads, kind))
    return feats


def train(feats, hidden, seed, epochs, lr=0.35, momentum=0.9, verbose=True):
    """Full-batch SGD with momentum + cosine lr decay (v2-trainer style).
    Masked multi-head softmax cross-entropy: each sample supervises only the
    axes it expresses. Weights are rounded to f32 after every update so the
    Python model matches the emitted Rust weights bit for bit."""
    rng = random.Random(seed)
    w1 = [[f32(rng.gauss(0.0, 0.6)) for _ in range(128)] for _ in range(hidden)]
    b1 = [f32(rng.gauss(0.0, 0.3)) for _ in range(hidden)]
    w2 = [[f32(rng.gauss(0.0, 0.6)) for _ in range(hidden)] for _ in range(NLOGITS)]
    b2 = [f32(rng.gauss(0.0, 0.3)) for _ in range(NLOGITS)]
    vw1 = [[0.0] * 128 for _ in range(hidden)]
    vb1 = [0.0] * hidden
    vw2 = [[0.0] * hidden for _ in range(NLOGITS)]
    vb2 = [0.0] * NLOGITS
    n = len(feats)
    inv_n = 1.0 / n
    t0 = time.time()
    for epoch in range(epochs):
        cur_lr = lr * (0.5 * (1.0 + math.cos(math.pi * epoch / max(1, epochs - 1))))
        gw1 = [[0.0] * 128 for _ in range(hidden)]
        gb1 = [0.0] * hidden
        gw2 = [[0.0] * hidden for _ in range(NLOGITS)]
        gb2 = [0.0] * NLOGITS
        for nz, heads, _kind in feats:
            h = [0.0] * hidden
            for j in range(hidden):
                row = w1[j]
                z = b1[j]
                for i, v in nz:
                    z += row[i] * v
                h[j] = z if z > 0.0 else 0.0
            gh = [0.0] * hidden
            for a0, a1, tgt in heads:
                y = []
                for k in range(a0, a1):
                    row = w2[k]
                    z = b2[k]
                    s = 0.0
                    for j in range(hidden):
                        s += row[j] * h[j]
                    y.append(z + s)
                m = max(y)
                ex = [math.exp(v - m) for v in y]
                ssum = sum(ex)
                inv_s = 1.0 / ssum
                for off in range(a1 - a0):
                    k = a0 + off
                    g = ex[off] * inv_s * inv_n
                    if off == tgt:
                        g -= inv_n
                    if g == 0.0:
                        continue
                    gb2[k] += g
                    grow = gw2[k]
                    wrow = w2[k]
                    for j in range(hidden):
                        grow[j] += g * h[j]
                        gh[j] += g * wrow[j]
            for j in range(hidden):
                if h[j] > 0.0 and gh[j] != 0.0:
                    g = gh[j]
                    gb1[j] += g
                    row = gw1[j]
                    for i, v in nz:
                        row[i] += g * v
        for j in range(hidden):
            vrow = vw1[j]
            grow = gw1[j]
            wrow = w1[j]
            for i in range(128):
                v = momentum * vrow[i] - cur_lr * grow[i]
                vrow[i] = v
                wrow[i] = f32(wrow[i] + v)
            vb = momentum * vb1[j] - cur_lr * gb1[j]
            vb1[j] = vb
            b1[j] = f32(b1[j] + vb)
        for k in range(NLOGITS):
            vrow = vw2[k]
            grow = gw2[k]
            wrow = w2[k]
            for j in range(hidden):
                v = momentum * vrow[j] - cur_lr * grow[j]
                vrow[j] = v
                wrow[j] = f32(wrow[j] + v)
            vb = momentum * vb2[k] - cur_lr * gb2[k]
            vb2[k] = vb
            b2[k] = f32(b2[k] + vb)
        if verbose and (epoch + 1) % 200 == 0:
            print(f"  epoch {epoch + 1}/{epochs} lr={cur_lr:.4f} [{time.time() - t0:.0f}s]")
    return w1, b1, w2, b2


def predict_heads(w1, b1, w2, b2, nz):
    h = [0.0] * len(b1)
    for j in range(len(b1)):
        row = w1[j]
        z = b1[j]
        for i, v in nz:
            z += row[i] * v
        h[j] = z if z > 0.0 else 0.0
    out = []
    for a0, a1 in SLICES:
        best, bi = -1e30, 0
        for k in range(a0, a1):
            row = w2[k]
            z = b2[k]
            s = 0.0
            for j in range(len(h)):
                s += row[j] * h[j]
            z += s
            if z > best:
                best, bi = z, k - a0
        out.append(bi)
    return out


def evaluate(feats, model):
    w1, b1, w2, b2 = model
    per_head_ok = [0] * len(AXES)
    per_head_n = [0] * len(AXES)
    full_ok = 0
    for nz, heads, _kind in feats:
        pred = predict_heads(w1, b1, w2, b2, nz)
        ok = True
        for a0, a1, tgt in heads:
            ai = next(idx for idx, (s0, _s1) in enumerate(SLICES) if s0 == a0)
            per_head_n[ai] += 1
            if pred[ai] == tgt:
                per_head_ok[ai] += 1
            else:
                ok = False
        if ok:
            full_ok += 1
    return full_ok, len(feats), per_head_ok, per_head_n


def curated_regression(model):
    """The 8 frozen v1 prompts (old 5 axes) and 8 v3 prompts (all 9 axes) must
    reproduce their expectations. Returns (v1_ok, v1_fails, v3_ok, v3_fails)."""
    w1, b1, w2, b2 = model

    def bad_axes(text, labels, naxes):
        nz = [(i, v) for i, v in enumerate(featurize(text)) if v > 0.0]
        pred = predict_heads(w1, b1, w2, b2, nz)
        return {AXES[ai]: (labels[AXES[ai]], VALUES[AXES[ai]][pred[ai]])
                for ai in range(naxes)
                if pred[ai] != VALUES[AXES[ai]].index(labels[AXES[ai]])}

    ok1, fails1 = 0, []
    for text, labels in CURATED:
        bad = bad_axes(text, labels, 5)
        if bad:
            fails1.append((text, bad))
        else:
            ok1 += 1
    ok3, fails3 = 0, []
    for text in CURATED_V3:
        bad = bad_axes(text, cue_labels(text), 9)
        if bad:
            fails3.append((text, bad))
        else:
            ok3 += 1
    return ok1, fails1, ok3, fails3


# ------------------------------------------------------------------ artifacts

def rust_array(name: str, ty: str, vals) -> str:
    # .9g is the shortest format that round-trips every IEEE-754 f32 exactly
    # (the prototype's .8f could lose precision for |v| < 1e-4); Rust parses
    # the literal as f64 then rounds to f32, giving bit-identical weights.
    body = ", ".join(f"{v:.9g}" for v in vals)
    # #[rustfmt::skip] keeps the generated one-line arrays rustfmt-stable
    return f"#[rustfmt::skip]\npub const {name}: [{ty}; {len(vals)}] = [{body}];\n"


def gen_weights_rs(w1, b1, w2, b2, hidden, seed, epochs) -> str:
    flat_w1 = [v for row in w1 for v in row]
    flat_w2 = [v for row in w2 for v in row]
    out = [
        "// Generated by train/build_worm_brains.py --train. Do not edit by hand.",
        f"// Director v3 (world-catalog vocabulary): 128-dim FNV word-bag features",
        f"// -> {hidden} ReLU -> {NLOGITS} logits, 9 heads sliced in src/brains.rs",
        f"// (ENV_SLICES): speed/theme/walls/obstacles/food/atmosphere/scene/clouds/time.",
        f"// Oracle corpus: cue-consistent (renderer/src/cues.rs port); holdout agreement",
        f"// and reproduce commands in train/baselines.md. Seed {seed}, {epochs} epochs.",
        "// The frozen autopilot weights live in src/weights.rs and are NOT touched here.",
        "",
    ]
    out.append(rust_array("ENV_W1", "f32", flat_w1))
    out.append(rust_array("ENV_B1", "f32", b1))
    out.append(rust_array("ENV_W2", "f32", flat_w2))
    out.append(rust_array("ENV_B2", "f32", b2))
    return "\n".join(out) + "\n"


def write_baselines(stats, train_n, hold_n, full, tot, ph_ok, ph_n, cur_ok,
                    cur3_ok, fixed_full, fixed_tot, seed, hidden, epochs, lr, dropped):
    agree = full / tot if tot else 0.0
    lines = [
        "# Director training baselines (world-catalog vocabulary)",
        "",
        f"Generated by `train/build_worm_brains.py --train`. Do not edit by hand.",
        "",
        "## Model",
        "",
        f"- Shape: 128 (FNV-1a word bag, L2-normalized) -> {hidden} ReLU -> {NLOGITS} logits",
        f"- Heads (slices): " + ", ".join(
            f"{a}({SLICES[i][0]},{SLICES[i][1]})" for i, a in enumerate(AXES)),
        f"- Seed {seed}, {epochs} epochs, lr {lr} cosine-decayed, momentum 0.9,",
        "  full-batch SGD, f32-rounded updates (Python/Rust bit parity).",
        "",
        "## Corpus",
        "",
        f"- {stats['entries']} oracle sentences ({stats['fixed']} fixed: 8 frozen v1 curated",
        f"  prompts + 8 v3 nine-axis curated + 12 catalog-brief examples + 2 UI vibe",
        f"  buttons + 15 miss-case preferences + combo sentences;",
        f"  {stats['generated']} generated from {stats['phrases_selected']} cue phrases",
        f"  in template contexts).",
        f"- Labels: 1:1 port of renderer/src/cues.rs (first-match-wins), validated",
        "  against the renderer's own test expectations at build time. Unexpressed",
        "  atmosphere defaults to CLEAR (matches the renderer's Env::default).",
        f"- Hash-collision guard: {dropped} sentences dropped because their 128-bucket",
        "  bag would collide with a conflicting label (same axis, different value).",
        "  Audit: 0 impossible pairs, every head value covered by >= 3 entries.",
        "",
        "## Results",
        "",
        f"- Holdout oracle agreement (phrase-stratified 25%, full match on all",
        f"  labelled axes): **{full}/{tot} = {agree:.1%}**",
        f"- Frozen v1 curated regression (old 5 axes): {cur_ok}/{len(CURATED)}",
        f"- v3 curated regression (all 9 axes): {cur3_ok}/{len(CURATED_V3)}",
        f"- Fixed-entry agreement (in-sample, task/vibe/combo/curated/pref): "
        f"{fixed_full}/{fixed_tot} = {fixed_full / fixed_tot:.1%}" if fixed_tot else "",
        "- Per-head holdout accuracy: " + ", ".join(
            f"{a} {ph_ok[i]}/{ph_n[i]}" for i, a in enumerate(AXES) if ph_n[i]),
        "",
        "## Reproduce",
        "",
        "```sh",
        "python3 train/build_worm_brains.py --train --verify",
        "cargo check --target wasm32-wasip2   # root crate (host build may refuse spin-sdk)",
        "```",
        "",
        "Weights land in `src/weights_director.rs`; the frozen autopilot in",
        "`src/weights.rs` is never modified by the trainer.",
        "",
    ]
    (REPO / "train" / "baselines.md").write_text("\n".join(l for l in lines if l is not None))


# ---------------------------------------------------------------- commands

def cmd_train(args):
    check_cue_port()
    check_values_vs_game_rs()
    entries, stats = build_corpus(templates_per_phrase=args.templates,
                                  max_per_value=args.max_per_value)
    problems, counts, n_imp = audit(entries)
    print(f"corpus: {stats['entries']} entries ({stats['generated']} generated, "
          f"{stats['fixed']} fixed, {stats['dropped']} dropped by collision guard)")
    if problems:
        for p in problems[:20]:
            print("  AUDIT:", p)
        raise SystemExit(f"corpus audit failed: {n_imp} impossible pairs, "
                         f"{len(problems) - n_imp} coverage issues")
    feats = make_features(entries)
    rng = random.Random(args.split_seed)
    train_idx, hold_idx = stratified_split(entries, rng)
    train_feats = [feats[i] for i in train_idx]
    hold_feats = [feats[i] for i in hold_idx]
    print(f"train {len(train_feats)} / holdout {len(hold_feats)} "
          f"(seed {args.seed}, hidden {args.hidden}, epochs {args.epochs})")
    t0 = time.time()
    model = train(train_feats, args.hidden, args.seed, args.epochs,
                  lr=args.lr, verbose=True)
    print(f"trained in {time.time() - t0:.0f}s")

    full, tot, ph_ok, ph_n = evaluate(hold_feats, model)
    agree = full / tot if tot else 0.0
    cur_ok, cur_fails, cur3_ok, cur3_fails = curated_regression(model)
    fixed_feats = [feats[i] for i in train_idx if entries[i][2] != "generated"]
    fixed_full, fixed_tot, _, _ = evaluate(fixed_feats, model)

    print(f"holdout oracle agreement: {full}/{tot} = {agree:.1%}")
    print(f"curated regression (v1, old 5 axes): {cur_ok}/{len(CURATED)}")
    for text, bad in cur_fails:
        print(f"  CURATED FAIL {text!r}: {bad}")
    print(f"curated regression (v3, all 9 axes): {cur3_ok}/{len(CURATED_V3)}")
    for text, bad in cur3_fails:
        print(f"  CURATED_V3 FAIL {text!r}: {bad}")
    print(f"fixed-entry agreement: {fixed_full}/{fixed_tot}")

    ok = True
    if agree < 0.97:
        print(f"FAIL: holdout agreement {agree:.1%} below 97%")
        ok = False
    if cur_ok != len(CURATED):
        print("FAIL: v1 curated regression incomplete")
        ok = False
    if cur3_ok != len(CURATED_V3):
        print("FAIL: v3 curated regression incomplete")
        ok = False

    w1, b1, w2, b2 = model
    weights_path = REPO / "src" / "weights_director.rs"
    weights_path.write_text(gen_weights_rs(w1, b1, w2, b2, args.hidden,
                                           args.seed, args.epochs))
    print(f"wrote {weights_path.relative_to(REPO)}")
    write_baselines(stats, len(train_feats), len(hold_feats), full, tot, ph_ok,
                    ph_n, cur_ok, cur3_ok, fixed_full, fixed_tot, args.seed,
                    args.hidden, args.epochs, args.lr, stats["dropped"])
    print("wrote train/baselines.md")
    print("TRAIN", "ok" if ok else "FAILED")
    return ok


def parse_env_weights(text):
    def arr(name):
        m = re.search(rf"pub const {name}: \[f32; (\d+)\] = \[([^\]]+)\];", text)
        if not m:
            raise SystemExit(f"weights_director.rs missing {name}")
        n = int(m.group(1))
        vals = [float(v) for v in m.group(2).split(",")]
        if len(vals) != n:
            raise SystemExit(f"weights_director.rs {name}: declared {n}, parsed {len(vals)}")
        return n, vals

    n_w1, flat_w1 = arr("ENV_W1")
    n_b1, b1 = arr("ENV_B1")
    n_w2, flat_w2 = arr("ENV_W2")
    n_b2, b2 = arr("ENV_B2")
    hidden = n_b1
    if n_w1 != hidden * 128 or n_w2 != NLOGITS * hidden or n_b2 != NLOGITS:
        raise SystemExit(f"weights_director.rs shape inconsistent: W1={n_w1} B1={n_b1} "
                         f"W2={n_w2} B2={n_b2} (expected hidden*128, {NLOGITS}*hidden, {NLOGITS})")
    # unflatten row-major
    w1 = [flat_w1[j * 128:(j + 1) * 128] for j in range(hidden)]
    w2 = [flat_w2[k * hidden:(k + 1) * hidden] for k in range(NLOGITS)]
    return w1, b1, w2, b2


def cmd_verify(args):
    check_cue_port()
    path = REPO / "src" / "weights_director.rs"
    if not path.exists():
        raise SystemExit("FAIL: src/weights_director.rs missing — run --train first")
    model = parse_env_weights(path.read_text())
    entries, _stats = build_corpus(templates_per_phrase=args.templates,
                                   max_per_value=args.max_per_value)
    feats = make_features(entries)
    rng = random.Random(args.split_seed)
    _train_idx, hold_idx = stratified_split(entries, rng)
    hold_feats = [feats[i] for i in hold_idx]
    full, tot, ph_ok, ph_n = evaluate(hold_feats, model)
    agree = full / tot if tot else 0.0
    cur_ok, cur_fails, cur3_ok, cur3_fails = curated_regression(model)
    fixed_feats = [feats[i] for i in range(len(entries)) if entries[i][2] != "generated"]
    fixed_full, fixed_tot, _, _ = evaluate(fixed_feats, model)

    print(f"holdout oracle agreement (committed weights): {full}/{tot} = {agree:.1%}")
    for i, a in enumerate(AXES):
        if ph_n[i]:
            print(f"  {a}: {ph_ok[i]}/{ph_n[i]}")
    print(f"curated regression (v1, old 5 axes): {cur_ok}/{len(CURATED)}")
    for text, bad in cur_fails:
        print(f"  CURATED FAIL {text!r}: {bad}")
    print(f"curated regression (v3, all 9 axes): {cur3_ok}/{len(CURATED_V3)}")
    for text, bad in cur3_fails:
        print(f"  CURATED_V3 FAIL {text!r}: {bad}")
    print(f"fixed-entry agreement: {fixed_full}/{fixed_tot}")

    ok = True
    if agree < 0.97:
        print(f"FAIL: holdout agreement {agree:.1%} below 97%")
        ok = False
    if cur_ok != len(CURATED):
        print("FAIL: v1 curated regression incomplete")
        ok = False
    if cur3_ok != len(CURATED_V3):
        print("FAIL: v3 curated regression incomplete")
        ok = False
    if fixed_tot and fixed_full < fixed_tot:
        print(f"WARN: fixed-entry agreement {fixed_full}/{fixed_tot} < 100%")
    if not (REPO / "train" / "baselines.md").exists():
        print("FAIL: train/baselines.md missing")
        ok = False
    print("VERIFY", "ok" if ok else "FAILED")
    return ok


def main():
    ap = argparse.ArgumentParser(
        description=(__doc__ or "worm director builder").splitlines()[0])
    ap.add_argument("--train", action="store_true", help="retrain and regenerate artifacts")
    ap.add_argument("--verify", action="store_true", help="check committed weights")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--split-seed", type=int, default=11, help="holdout split seed")
    ap.add_argument("--hidden", type=int, default=HIDDEN)
    ap.add_argument("--epochs", type=int, default=1200)
    ap.add_argument("--lr", type=float, default=0.35)
    ap.add_argument("--templates", type=int, default=5, help="templates per phrase")
    ap.add_argument("--max-per-value", type=int, default=3, help="phrases per head value")
    args = ap.parse_args()
    if args.hidden != HIDDEN:
        raise SystemExit("--hidden must stay 32: src/brains.rs ENV_SLICES and the "
                         "committed weights shape are fixed (see train/baselines.md)")
    if not args.train and not args.verify:
        ap.print_help()
        raise SystemExit(2)
    status = 0
    if args.train:
        status |= 0 if cmd_train(args) else 1
    if args.verify:
        status |= 0 if cmd_verify(args) else 1
    raise SystemExit(status)


if __name__ == "__main__":
    main()