//! The world catalog — one stretchable data table per world axis.
//!
//! Every cosmetic/world feature the game understands (themes incl. holidays,
//! atmospheres, scenes, cloud genera, times of day, worm auras) lives here as
//! plain data. Adding an entry to a table is the whole "feature" on the data
//! side: `game.rs` parses the names, `cues.rs` recognizes the words,
//! `palette.rs` resolves lighting, `render.rs` draws it, `audio.rs` sounds it.
//!
//! Pure data + lookups only — no wasm deps, host-testable.
#![allow(dead_code)] // render.rs/audio.rs consume the rest as each axis is drawn.

/// One theme: palette + audio rig + worm aura + suggested atmosphere.
#[derive(Clone, Copy)]
pub struct ThemeDef {
    pub name: &'static str,
    pub label: &'static str,
    /// sRGB hex colors, resolved through `palette::hex`/`to_linear`.
    pub bg: &'static str,
    pub grid: &'static str,
    pub head: &'static str,
    pub body: &'static str,
    pub food: &'static str,
    pub rock: &'static str,
    pub border: &'static str,
    pub light_dir: [f32; 3],
    pub light_color: &'static str,
    pub ambient: &'static str,
    pub fog: &'static str,
    pub fog_density: f32,
    pub food_emissive: f32,
    /// Chill-audio rig settings (see `audio.rs` for the voice names).
    pub audio: AudioDef,
    /// Cosmetic aura around the worm — never gameplay-affecting.
    pub aura: AuraDef,
    /// Atmosphere this theme pairs nicely with (vibe buttons / presets).
    pub default_atmos: &'static str,
}

/// Per-theme audio settings for the WebAudio rig.
#[derive(Clone, Copy)]
pub struct AudioDef {
    /// Voice character: triangle | pluck | bell | membrane | warm | musicbox | eerie | gong.
    pub voice: &'static str,
    /// Pentatonic-ish scale offsets in semitones from the root.
    pub scale: [i32; 5],
    /// Root note as MIDI number (60 = C4).
    pub base_midi: i32,
    /// Reverb mix 0..1 and echo feedback 0..1.
    pub reverb: f32,
    pub delay: f32,
    /// Instrument bus level in dB (chill bar: everything sits around -10..-16).
    pub level_db: f32,
    /// Death phrase style — a gentle falling line, never a scare sting.
    pub death: &'static str,
}

/// Cosmetic particle aura trailing the worm (render-side only).
#[derive(Clone, Copy)]
pub struct AuraDef {
    pub color: &'static str,
    /// mote | petal | ember | frost | sparkle | wisp | leaf | confetti |
    /// heart | shamrock | spark | lantern | flame | digital. Unknown → mote.
    pub kind: &'static str,
    /// Emissions per second around the head (0 = off).
    pub rate: f32,
}

/// One atmosphere: particle weather + fog/light/sky modifiers + sound.
#[derive(Clone, Copy)]
pub struct AtmosphereDef {
    pub name: &'static str,
    pub label: &'static str,
    /// Particle behavior: none | streak | drip | flake | rise | swirl | mote |
    /// debris | spark | band. Unknown → none.
    pub particles: &'static str,
    pub p_color: &'static str,
    pub p_count: u32,
    pub p_speed: f32,
    pub p_size: f32,
    /// 0..1 additive glow (fireflies, embers, lava).
    pub p_glow: f32,
    /// Multiplier on the theme's fog density, plus flat addition.
    pub fog_mul: f32,
    pub fog_add: f32,
    /// Multiplier on resolved ambient light.
    pub ambient_mul: f32,
    /// Sky tint blend (linear rgb + amount 0..1) over the theme/time sky.
    pub sky_tint: [f32; 3],
    pub sky_amt: f32,
    /// Ambient sound signature: none | swell | rumble | air | shimmer | crackle | wind.
    pub sound: &'static str,
    /// Cosmetic "hazard" flag — shown as a chip, never damages the worm.
    pub hazard: bool,
}

/// One background scene: ground treatment + decor ring around the board.
#[derive(Clone, Copy)]
pub struct SceneDef {
    pub name: &'static str,
    pub label: &'static str,
    /// Brightness multiplier on floor/grid colors.
    pub ground_mul: f32,
    /// Decor kind: none | city | canyon | desert | ocean | space | forest | mountain.
    pub decor: &'static str,
    /// Accent color for decor lights/details.
    pub accent: &'static str,
    pub fog_mul: f32,
    /// Starfield amount 0..1 (space = 1).
    pub stars: f32,
    /// Worm special: none | bubbles | startrail | dust.
    pub worm_special: &'static str,
}

/// One cloud genus (the 10 WMO high/low families + a clear-sky entry).
#[derive(Clone, Copy)]
pub struct CloudDef {
    pub name: &'static str,
    pub label: &'static str,
    /// Cloud deck altitude in world units.
    pub altitude: f32,
    /// Number of cloud clusters.
    pub clusters: u32,
    /// Shape: none | wispy | puff | layer | anvil | tower.
    pub shape: &'static str,
    pub color: &'static str,
    /// 0..1 visual density (drives cube count per cluster + opacity feel).
    pub opacity: f32,
    /// Horizontal drift speed (world units/s, wraps).
    pub drift: f32,
    /// Cluster scale multiplier.
    pub scale: f32,
    /// Rain-bearing genus (UI hint + sky darkening).
    pub rain_hint: bool,
}

/// One time of day: sky + light + fog tint + stars.
#[derive(Clone, Copy)]
pub struct TimeDef {
    pub name: &'static str,
    pub label: &'static str,
    pub sky: &'static str,
    pub light_dir: [f32; 3],
    pub light_color: &'static str,
    pub ambient: &'static str,
    /// Fog tint blend over the theme fog (linear rgb + amount).
    pub fog_tint: [f32; 3],
    pub fog_amt: f32,
    /// Star visibility 0..1 (render adds emissive sky dots).
    pub stars: f32,
}

// ------------------------------------------------------------------ themes --
// The four original director themes keep their exact palettes; the holiday +
// extended set follows the same structure. Colors are sRGB hex; lighting is
// authored per theme and re-tinted by time of day in `palette::for_env`.

pub const THEMES: &[ThemeDef] = &[
    ThemeDef {
        name: "CYBER", label: "Cyber",
        bg: "#090d1a", grid: "#161e38", head: "#22d3ee", body: "#6366f1",
        food: "#f43f5e", rock: "#475569", border: "#ec4899",
        light_dir: [-0.45, -1.0, -0.35], light_color: "#bfe9ff", ambient: "#141b33",
        fog: "#0a0e1c", fog_density: 0.035, food_emissive: 1.1,
        audio: AudioDef { voice: "triangle", scale: [0, 2, 4, 7, 9], base_midi: 48, reverb: 0.30, delay: 0.20, level_db: -14.0, death: "sub" },
        aura: AuraDef { color: "#22d3ee", kind: "mote", rate: 0.5 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "MATRIX", label: "Matrix",
        bg: "#040d07", grid: "#0b2413", head: "#4ade80", body: "#16a34a",
        food: "#bef264", rock: "#1e3a29", border: "#22c55e",
        light_dir: [-0.4, -1.0, -0.3], light_color: "#baffc9", ambient: "#0c1f12",
        fog: "#06180d", fog_density: 0.055, food_emissive: 1.4,
        audio: AudioDef { voice: "triangle", scale: [0, 3, 5, 7, 10], base_midi: 60, reverb: 0.12, delay: 0.30, level_db: -15.0, death: "blipdown" },
        aura: AuraDef { color: "#4ade80", kind: "digital", rate: 0.4 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "GARDEN", label: "Garden",
        bg: "#f4f7ee", grid: "#e2ebd5", head: "#15803d", body: "#4ade80",
        food: "#e11d48", rock: "#78716c", border: "#16a34a",
        light_dir: [-0.5, -1.0, -0.4], light_color: "#fff6e0", ambient: "#cfd8c2",
        fog: "#e8eedd", fog_density: 0.0, food_emissive: 0.35,
        audio: AudioDef { voice: "pluck", scale: [0, 2, 4, 7, 9], base_midi: 60, reverb: 0.40, delay: 0.05, level_db: -11.0, death: "pluckdown" },
        aura: AuraDef { color: "#f9a8d4", kind: "petal", rate: 0.35 },
        default_atmos: "PETALS",
    },
    ThemeDef {
        name: "VOLCANO", label: "Volcano",
        bg: "#140906", grid: "#2a120c", head: "#fb923c", body: "#dc2626",
        food: "#facc15", rock: "#57534e", border: "#f97316",
        light_dir: [-0.3, -1.0, -0.2], light_color: "#ffb27a", ambient: "#2a1410",
        fog: "#1c0b06", fog_density: 0.05, food_emissive: 1.2,
        audio: AudioDef { voice: "membrane", scale: [0, 3, 5, 7, 10], base_midi: 36, reverb: 0.20, delay: 0.10, level_db: -10.0, death: "rumble" },
        aura: AuraDef { color: "#fb923c", kind: "ember", rate: 0.45 },
        default_atmos: "EMBERFALL",
    },
    ThemeDef {
        name: "ARCTIC", label: "Arctic",
        bg: "#0a1622", grid: "#1d3a52", head: "#bae6fd", body: "#38bdf8",
        food: "#e0f2fe", rock: "#5b7083", border: "#7dd3fc",
        light_dir: [-0.4, -1.0, -0.3], light_color: "#dff6ff", ambient: "#182c40",
        fog: "#0d1e30", fog_density: 0.05, food_emissive: 1.25,
        audio: AudioDef { voice: "bell", scale: [0, 2, 4, 7, 9], base_midi: 72, reverb: 0.50, delay: 0.15, level_db: -16.0, death: "belldown" },
        aura: AuraDef { color: "#bae6fd", kind: "frost", rate: 0.3 },
        default_atmos: "SNOW",
    },
    ThemeDef {
        name: "DUSK", label: "Dusk",
        bg: "#1c1028", grid: "#38224e", head: "#fcd34d", body: "#a855f7",
        food: "#fb7185", rock: "#4c3a63", border: "#f472b6",
        light_dir: [-0.7, -0.75, -0.25], light_color: "#ffb27a", ambient: "#2e2044",
        fog: "#251735", fog_density: 0.055, food_emissive: 1.05,
        audio: AudioDef { voice: "warm", scale: [0, 2, 4, 7, 9], base_midi: 48, reverb: 0.35, delay: 0.25, level_db: -13.0, death: "warmdown" },
        aura: AuraDef { color: "#fbbf24", kind: "mote", rate: 0.3 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "CHRISTMAS", label: "Christmas",
        bg: "#0d1511", grid: "#20372a", head: "#f8fafc", body: "#dc2626",
        food: "#fbbf24", rock: "#3d4a52", border: "#22c55e",
        light_dir: [-0.4, -1.0, -0.3], light_color: "#ffeed2", ambient: "#1d2f24",
        fog: "#12201a", fog_density: 0.04, food_emissive: 1.35,
        audio: AudioDef { voice: "musicbox", scale: [0, 2, 4, 7, 9], base_midi: 72, reverb: 0.45, delay: 0.10, level_db: -14.0, death: "boxdown" },
        aura: AuraDef { color: "#fef3c7", kind: "sparkle", rate: 0.5 },
        default_atmos: "SNOW",
    },
    ThemeDef {
        name: "HALLOWEEN", label: "Halloween",
        bg: "#130a16", grid: "#2c1733", head: "#fb923c", body: "#7c3aed",
        food: "#f97316", rock: "#413449", border: "#a855f7",
        light_dir: [-0.35, -1.0, -0.4], light_color: "#e3c7ff", ambient: "#241531",
        fog: "#190e21", fog_density: 0.065, food_emissive: 1.5,
        audio: AudioDef { voice: "eerie", scale: [0, 3, 5, 7, 10], base_midi: 57, reverb: 0.55, delay: 0.30, level_db: -16.0, death: "eeredown" },
        aura: AuraDef { color: "#a855f7", kind: "wisp", rate: 0.4 },
        default_atmos: "EERIE",
    },
    ThemeDef {
        name: "THANKSGIVING", label: "Thanksgiving",
        bg: "#180f07", grid: "#35240f", head: "#fbbf24", body: "#b45309",
        food: "#f59e0b", rock: "#4a3b2a", border: "#d97706",
        light_dir: [-0.55, -0.9, -0.3], light_color: "#ffd9a0", ambient: "#2c2013",
        fog: "#1f150b", fog_density: 0.045, food_emissive: 1.15,
        audio: AudioDef { voice: "warm", scale: [0, 2, 4, 7, 9], base_midi: 48, reverb: 0.25, delay: 0.10, level_db: -11.0, death: "warmdown" },
        aura: AuraDef { color: "#f59e0b", kind: "leaf", rate: 0.3 },
        default_atmos: "PETALS",
    },
    ThemeDef {
        name: "NEWYEAR", label: "New Year's",
        bg: "#0a0e20", grid: "#20294c", head: "#fde68a", body: "#818cf8",
        food: "#fbbf24", rock: "#364161", border: "#facc15",
        light_dir: [-0.4, -1.0, -0.35], light_color: "#cfe0ff", ambient: "#1a2140",
        fog: "#0e1330", fog_density: 0.04, food_emissive: 1.4,
        audio: AudioDef { voice: "bell", scale: [0, 2, 4, 7, 9], base_midi: 72, reverb: 0.40, delay: 0.20, level_db: -14.0, death: "chimedown" },
        aura: AuraDef { color: "#fde68a", kind: "confetti", rate: 0.55 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "VALENTINE", label: "Valentine's",
        bg: "#1d0f17", grid: "#3d1e2e", head: "#fda4af", body: "#f472b6",
        food: "#ef4444", rock: "#4e2e3d", border: "#fb7185",
        light_dir: [-0.45, -0.95, -0.3], light_color: "#ffd6e0", ambient: "#33202b",
        fog: "#24121c", fog_density: 0.04, food_emissive: 1.2,
        audio: AudioDef { voice: "musicbox", scale: [0, 2, 4, 7, 9], base_midi: 65, reverb: 0.45, delay: 0.15, level_db: -15.0, death: "boxdown" },
        aura: AuraDef { color: "#fb7185", kind: "heart", rate: 0.35 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "STPATRICK", label: "St. Patrick's",
        bg: "#07150d", grid: "#123322", head: "#86efac", body: "#22c55e",
        food: "#fbbf24", rock: "#33473c", border: "#4ade80",
        light_dir: [-0.4, -1.0, -0.3], light_color: "#d9ffe6", ambient: "#143024",
        fog: "#0a1f14", fog_density: 0.045, food_emissive: 1.3,
        audio: AudioDef { voice: "pluck", scale: [0, 2, 4, 7, 9], base_midi: 55, reverb: 0.30, delay: 0.10, level_db: -12.0, death: "pluckdown" },
        aura: AuraDef { color: "#4ade80", kind: "shamrock", rate: 0.35 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "EASTER", label: "Easter",
        bg: "#f6f1fa", grid: "#e6d9f2", head: "#f9a8d4", body: "#c4b5fd",
        food: "#fcd34d", rock: "#b0a8b9", border: "#f0abfc",
        light_dir: [-0.5, -1.0, -0.4], light_color: "#fff4e8", ambient: "#ded2e8",
        fog: "#ece2f4", fog_density: 0.0, food_emissive: 0.5,
        audio: AudioDef { voice: "bell", scale: [0, 2, 4, 7, 9], base_midi: 67, reverb: 0.50, delay: 0.10, level_db: -15.0, death: "belldown" },
        aura: AuraDef { color: "#fcd34d", kind: "petal", rate: 0.3 },
        default_atmos: "PETALS",
    },
    ThemeDef {
        name: "JULY4", label: "Fourth of July",
        bg: "#0a0e1e", grid: "#1d2b4d", head: "#f8fafc", body: "#ef4444",
        food: "#60a5fa", rock: "#35415e", border: "#f8fafc",
        light_dir: [-0.4, -1.0, -0.3], light_color: "#dce8ff", ambient: "#182242",
        fog: "#0d1330", fog_density: 0.04, food_emissive: 1.45,
        audio: AudioDef { voice: "bell", scale: [0, 2, 4, 7, 9], base_midi: 60, reverb: 0.45, delay: 0.25, level_db: -14.0, death: "chimedown" },
        aura: AuraDef { color: "#f8fafc", kind: "spark", rate: 0.6 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "LUNAR", label: "Lunar New Year",
        bg: "#1c0909", grid: "#3d1616", head: "#fcd34d", body: "#dc2626",
        food: "#fde68a", rock: "#4a2a2a", border: "#f59e0b",
        light_dir: [-0.4, -1.0, -0.3], light_color: "#ffe3b0", ambient: "#301a1a",
        fog: "#220d0d", fog_density: 0.05, food_emissive: 1.35,
        audio: AudioDef { voice: "gong", scale: [0, 2, 4, 7, 9], base_midi: 50, reverb: 0.50, delay: 0.20, level_db: -12.0, death: "gondown" },
        aura: AuraDef { color: "#fbbf24", kind: "lantern", rate: 0.4 },
        default_atmos: "CLEAR",
    },
    ThemeDef {
        name: "DIWALI", label: "Diwali",
        bg: "#130b20", grid: "#2c1c44", head: "#fbbf24", body: "#e879f9",
        food: "#fb923c", rock: "#3d2c55", border: "#f472b6",
        light_dir: [-0.35, -1.0, -0.35], light_color: "#ffd9f2", ambient: "#251a3a",
        fog: "#170e28", fog_density: 0.05, food_emissive: 1.55,
        audio: AudioDef { voice: "bell", scale: [0, 2, 4, 7, 9], base_midi: 62, reverb: 0.55, delay: 0.25, level_db: -14.0, death: "belldown" },
        aura: AuraDef { color: "#fb923c", kind: "flame", rate: 0.45 },
        default_atmos: "CLEAR",
    },
];

// -------------------------------------------------------------- atmosphere --

pub const ATMOSPHERES: &[AtmosphereDef] = &[
    AtmosphereDef { name: "CLEAR", label: "Clear", particles: "none", p_color: "#000000", p_count: 0, p_speed: 0.0, p_size: 0.0, p_glow: 0.0, fog_mul: 1.0, fog_add: 0.0, ambient_mul: 1.0, sky_tint: [0.0; 3], sky_amt: 0.0, sound: "none", hazard: false },
    AtmosphereDef { name: "RAIN", label: "Rain", particles: "streak", p_color: "#a5c4e0", p_count: 220, p_speed: 9.0, p_size: 0.05, p_glow: 0.0, fog_mul: 1.0, fog_add: 0.05, ambient_mul: 0.92, sky_tint: [0.045, 0.065, 0.09], sky_amt: 0.25, sound: "swell", hazard: false },
    AtmosphereDef { name: "STORM", label: "Storm", particles: "streak", p_color: "#c7d7ee", p_count: 320, p_speed: 13.0, p_size: 0.06, p_glow: 0.1, fog_mul: 1.15, fog_add: 0.10, ambient_mul: 0.85, sky_tint: [0.015, 0.025, 0.045], sky_amt: 0.35, sound: "rumble", hazard: true },
    AtmosphereDef { name: "HURRICANE", label: "Hurricane", particles: "debris", p_color: "#8aa0b8", p_count: 140, p_speed: 7.0, p_size: 0.12, p_glow: 0.0, fog_mul: 1.2, fog_add: 0.14, ambient_mul: 0.78, sky_tint: [0.02, 0.035, 0.05], sky_amt: 0.40, sound: "wind", hazard: true },
    AtmosphereDef { name: "FOG", label: "Fog", particles: "mote", p_color: "#b8c4cf", p_count: 40, p_speed: 0.4, p_size: 0.5, p_glow: 0.0, fog_mul: 1.0, fog_add: 0.16, ambient_mul: 1.0, sky_tint: [0.30, 0.36, 0.42], sky_amt: 0.30, sound: "air", hazard: false },
    AtmosphereDef { name: "WETFOG", label: "Wet Fog", particles: "drip", p_color: "#9fb3c2", p_count: 90, p_speed: 2.2, p_size: 0.05, p_glow: 0.0, fog_mul: 1.0, fog_add: 0.18, ambient_mul: 0.95, sky_tint: [0.07, 0.09, 0.12], sky_amt: 0.20, sound: "air", hazard: false },
    AtmosphereDef { name: "EERIE", label: "Eerie Fog", particles: "mote", p_color: "#93a196", p_count: 55, p_speed: 0.3, p_size: 0.6, p_glow: 0.0, fog_mul: 1.1, fog_add: 0.22, ambient_mul: 0.80, sky_tint: [0.14, 0.20, 0.16], sky_amt: 0.35, sound: "air", hazard: true },
    AtmosphereDef { name: "SNOW", label: "Snow", particles: "flake", p_color: "#f1f5f9", p_count: 160, p_speed: 1.6, p_size: 0.09, p_glow: 0.15, fog_mul: 1.0, fog_add: 0.04, ambient_mul: 1.02, sky_tint: [0.60, 0.66, 0.72], sky_amt: 0.15, sound: "shimmer", hazard: false },
    AtmosphereDef { name: "SNOWSTORM", label: "Snowstorm", particles: "flake", p_color: "#e8eef5", p_count: 380, p_speed: 3.4, p_size: 0.11, p_glow: 0.2, fog_mul: 1.15, fog_add: 0.12, ambient_mul: 0.95, sky_tint: [0.45, 0.52, 0.60], sky_amt: 0.30, sound: "wind", hazard: true },
    AtmosphereDef { name: "LAVARAIN", label: "Lava Rain", particles: "debris", p_color: "#ff6a2a", p_count: 90, p_speed: 5.5, p_size: 0.16, p_glow: 1.0, fog_mul: 1.05, fog_add: 0.06, ambient_mul: 0.95, sky_tint: [0.20, 0.06, 0.02], sky_amt: 0.30, sound: "crackle", hazard: true },
    AtmosphereDef { name: "EMBERFALL", label: "Ember Fall", particles: "rise", p_color: "#fb923c", p_count: 70, p_speed: 1.1, p_size: 0.07, p_glow: 0.9, fog_mul: 1.0, fog_add: 0.03, ambient_mul: 1.0, sky_tint: [0.18, 0.09, 0.04], sky_amt: 0.18, sound: "crackle", hazard: false },
    AtmosphereDef { name: "PETALS", label: "Flowery Field", particles: "swirl", p_color: "#f9a8d4", p_count: 110, p_speed: 0.9, p_size: 0.08, p_glow: 0.1, fog_mul: 1.0, fog_add: 0.01, ambient_mul: 1.05, sky_tint: [0.75, 0.60, 0.70], sky_amt: 0.12, sound: "air", hazard: false },
    AtmosphereDef { name: "FIREFLIES", label: "Fireflies", particles: "mote", p_color: "#fde047", p_count: 60, p_speed: 0.5, p_size: 0.06, p_glow: 1.0, fog_mul: 1.0, fog_add: 0.02, ambient_mul: 1.0, sky_tint: [0.02, 0.04, 0.08], sky_amt: 0.12, sound: "shimmer", hazard: false },
    AtmosphereDef { name: "AURORA", label: "Aurora", particles: "band", p_color: "#34d399", p_count: 3, p_speed: 0.05, p_size: 1.0, p_glow: 0.8, fog_mul: 1.0, fog_add: 0.03, ambient_mul: 1.05, sky_tint: [0.02, 0.20, 0.14], sky_amt: 0.25, sound: "shimmer", hazard: false },
    AtmosphereDef { name: "METEORS", label: "Meteor Shower", particles: "spark", p_color: "#e2e8f0", p_count: 26, p_speed: 6.0, p_size: 0.08, p_glow: 1.0, fog_mul: 1.0, fog_add: 0.01, ambient_mul: 1.0, sky_tint: [0.05, 0.07, 0.12], sky_amt: 0.15, sound: "swell", hazard: true },
    AtmosphereDef { name: "ASHFALL", label: "Ashfall", particles: "flake", p_color: "#9ca3af", p_count: 130, p_speed: 0.8, p_size: 0.07, p_glow: 0.0, fog_mul: 1.05, fog_add: 0.08, ambient_mul: 0.90, sky_tint: [0.10, 0.11, 0.13], sky_amt: 0.25, sound: "air", hazard: false },
];

// ------------------------------------------------------------------ scenes --

pub const SCENES: &[SceneDef] = &[
    SceneDef { name: "PLAZA", label: "Plaza", ground_mul: 1.0, decor: "none", accent: "#38bdf8", fog_mul: 1.0, stars: 0.0, worm_special: "none" },
    SceneDef { name: "CITY", label: "City", ground_mul: 0.95, decor: "city", accent: "#22d3ee", fog_mul: 1.0, stars: 0.0, worm_special: "none" },
    SceneDef { name: "CANYON", label: "Grand Canyon", ground_mul: 1.05, decor: "canyon", accent: "#fb923c", fog_mul: 1.0, stars: 0.0, worm_special: "dust" },
    SceneDef { name: "DESERT", label: "Desert", ground_mul: 1.1, decor: "desert", accent: "#fbbf24", fog_mul: 1.02, stars: 0.0, worm_special: "dust" },
    SceneDef { name: "OCEAN", label: "Ocean", ground_mul: 0.9, decor: "ocean", accent: "#38bdf8", fog_mul: 1.05, stars: 0.0, worm_special: "bubbles" },
    SceneDef { name: "SPACE", label: "Space", ground_mul: 0.8, decor: "space", accent: "#a78bfa", fog_mul: 1.3, stars: 1.0, worm_special: "startrail" },
    SceneDef { name: "FOREST", label: "Forest", ground_mul: 0.95, decor: "forest", accent: "#4ade80", fog_mul: 1.0, stars: 0.0, worm_special: "dust" },
    SceneDef { name: "MOUNTAIN", label: "Mountain", ground_mul: 1.0, decor: "mountain", accent: "#e2e8f0", fog_mul: 1.08, stars: 0.25, worm_special: "dust" },
];

// ------------------------------------------------------------------ clouds --
// The ten WMO cloud genera plus a clear-sky entry.

pub const CLOUDS: &[CloudDef] = &[
    CloudDef { name: "NONE", label: "Clear Sky", altitude: 0.0, clusters: 0, shape: "none", color: "#ffffff", opacity: 0.0, drift: 0.0, scale: 0.0, rain_hint: false },
    CloudDef { name: "CIRRUS", label: "Cirrus", altitude: 13.5, clusters: 7, shape: "wispy", color: "#f8fafc", opacity: 0.55, drift: 0.35, scale: 1.6, rain_hint: false },
    CloudDef { name: "CIRROCUMULUS", label: "Cirrocumulus", altitude: 13.0, clusters: 9, shape: "puff", color: "#f1f5f9", opacity: 0.50, drift: 0.30, scale: 0.8, rain_hint: false },
    CloudDef { name: "CIRROSTRATUS", label: "Cirrostratus", altitude: 12.5, clusters: 5, shape: "layer", color: "#e2e8f0", opacity: 0.35, drift: 0.25, scale: 2.2, rain_hint: false },
    CloudDef { name: "ALTOCUMULUS", label: "Altocumulus", altitude: 10.5, clusters: 8, shape: "puff", color: "#e8eef6", opacity: 0.60, drift: 0.40, scale: 1.1, rain_hint: false },
    CloudDef { name: "ALTOSTRATUS", label: "Altostratus", altitude: 10.0, clusters: 4, shape: "layer", color: "#cbd5e1", opacity: 0.50, drift: 0.30, scale: 2.0, rain_hint: false },
    CloudDef { name: "NIMBOSTRATUS", label: "Nimbostratus", altitude: 8.5, clusters: 5, shape: "layer", color: "#94a3b8", opacity: 0.75, drift: 0.30, scale: 2.4, rain_hint: true },
    CloudDef { name: "CUMULUS", label: "Cumulus", altitude: 9.0, clusters: 7, shape: "puff", color: "#ffffff", opacity: 0.85, drift: 0.45, scale: 1.3, rain_hint: false },
    CloudDef { name: "STRATUS", label: "Stratus", altitude: 8.0, clusters: 4, shape: "layer", color: "#d7dee8", opacity: 0.65, drift: 0.20, scale: 2.2, rain_hint: false },
    CloudDef { name: "STRATOCUMULUS", label: "Stratocumulus", altitude: 8.5, clusters: 9, shape: "puff", color: "#e2e8f0", opacity: 0.70, drift: 0.35, scale: 1.0, rain_hint: false },
    CloudDef { name: "CUMULONIMBUS", label: "Cumulonimbus", altitude: 11.0, clusters: 4, shape: "tower", color: "#64748b", opacity: 0.90, drift: 0.50, scale: 1.8, rain_hint: true },
];

// ------------------------------------------------------------------- times --

pub const TIMES: &[TimeDef] = &[
    TimeDef { name: "DAWN", label: "Dawn", sky: "#eab08c", light_dir: [-0.8, -0.55, -0.3], light_color: "#ffc9a0", ambient: "#6b5a6e", fog_tint: [0.70, 0.50, 0.42], fog_amt: 0.30, stars: 0.15 },
    TimeDef { name: "DAY", label: "Day", sky: "#7ec3f0", light_dir: [-0.5, -1.0, -0.4], light_color: "#fff6e0", ambient: "#cfd8e3", fog_tint: [0.65, 0.78, 0.88], fog_amt: 0.15, stars: 0.0 },
    TimeDef { name: "GOLDEN", label: "Golden Hour", sky: "#f7c873", light_dir: [-0.85, -0.4, -0.25], light_color: "#ffbe6e", ambient: "#8a6f52", fog_tint: [0.85, 0.62, 0.38], fog_amt: 0.30, stars: 0.0 },
    TimeDef { name: "TWILIGHT", label: "Twilight", sky: "#6d5a9e", light_dir: [-0.7, -0.6, -0.3], light_color: "#b48ce0", ambient: "#4a3d66", fog_tint: [0.40, 0.32, 0.55], fog_amt: 0.30, stars: 0.30 },
    TimeDef { name: "NIGHT", label: "Night", sky: "#101a30", light_dir: [-0.4, -1.0, -0.4], light_color: "#7aa0d0", ambient: "#1c2740", fog_tint: [0.10, 0.15, 0.26], fog_amt: 0.35, stars: 0.80 },
    TimeDef { name: "MIDNIGHT", label: "Midnight", sky: "#070b16", light_dir: [-0.3, -1.0, -0.5], light_color: "#5570a0", ambient: "#101828", fog_tint: [0.05, 0.08, 0.15], fog_amt: 0.40, stars: 1.0 },
    TimeDef { name: "BLUE", label: "Blue Hour", sky: "#1e3a5f", light_dir: [-0.6, -0.8, -0.35], light_color: "#6e8fc0", ambient: "#22344e", fog_tint: [0.12, 0.20, 0.32], fog_amt: 0.35, stars: 0.50 },
];

// ----------------------------------------------------------------- lookups --
// Every lookup falls back to a sane default so unknown/legacy values never
// break a frame — same philosophy as `Palette::for_theme`'s `_` arm.

pub fn theme(name: &str) -> &'static ThemeDef {
    THEMES.iter().find(|t| t.name == name).unwrap_or(&THEMES[0])
}

pub fn atmosphere(name: &str) -> &'static AtmosphereDef {
    ATMOSPHERES.iter().find(|a| a.name == name).unwrap_or(&ATMOSPHERES[0])
}

pub fn scene(name: &str) -> &'static SceneDef {
    SCENES.iter().find(|s| s.name == name).unwrap_or(&SCENES[0])
}

pub fn cloud(name: &str) -> &'static CloudDef {
    CLOUDS.iter().find(|c| c.name == name).unwrap_or(&CLOUDS[0])
}

pub fn time(name: &str) -> &'static TimeDef {
    TIMES.iter().find(|t| t.name == name).unwrap_or(&TIMES[1]) // DAY
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_unique() {
        fn dupes(names: Vec<&str>) -> bool {
            let mut s: Vec<&str> = names;
            s.sort_unstable();
            s.windows(2).any(|w| w[0] == w[1])
        }
        assert!(!dupes(THEMES.iter().map(|t| t.name).collect()));
        assert!(!dupes(ATMOSPHERES.iter().map(|a| a.name).collect()));
        assert!(!dupes(SCENES.iter().map(|s| s.name).collect()));
        assert!(!dupes(CLOUDS.iter().map(|c| c.name).collect()));
        assert!(!dupes(TIMES.iter().map(|t| t.name).collect()));
    }

    #[test]
    fn lookups_hit_and_fall_back() {
        assert_eq!(theme("CHRISTMAS").label, "Christmas");
        assert_eq!(theme("NOPE").name, "CYBER");
        assert_eq!(atmosphere("LAVARAIN").hazard, true);
        assert_eq!(atmosphere("NOPE").name, "CLEAR");
        assert_eq!(scene("SPACE").decor, "space");
        assert_eq!(cloud("CUMULONIMBUS").rain_hint, true);
        assert_eq!(time("MIDNIGHT").stars, 1.0);
        assert_eq!(time("NOPE").name, "DAY");
    }

    #[test]
    fn cross_references_resolve() {
        // Every theme's default atmosphere and every cloud/atmos name used
        // anywhere must exist in its table.
        for t in THEMES {
            assert!(ATMOSPHERES.iter().any(|a| a.name == t.default_atmos));
        }
        for a in ATMOSPHERES {
            assert!(!a.particles.is_empty());
            assert!(a.fog_mul > 0.0);
        }
        for t in THEMES {
            assert_eq!(t.audio.scale.len(), 5);
            assert!(t.audio.scale.iter().all(|&s| (0..12).contains(&s)));
            assert!(t.audio.level_db <= -8.0, "chill bar: nothing louder than -8 dB");
        }
    }

    #[test]
    fn holiday_set_is_complete() {
        for name in [
            "CHRISTMAS", "HALLOWEEN", "THANKSGIVING", "NEWYEAR", "VALENTINE",
            "STPATRICK", "EASTER", "JULY4",
        ] {
            assert!(THEMES.iter().any(|t| t.name == name), "missing {name}");
        }
    }

    #[test]
    fn wmo_cloud_genera_present() {
        for name in [
            "CIRRUS", "CIRROCUMULUS", "CIRROSTRATUS", "ALTOCUMULUS",
            "ALTOSTRATUS", "NIMBOSTRATUS", "CUMULUS", "STRATUS",
            "STRATOCUMULUS", "CUMULONIMBUS",
        ] {
            assert!(CLOUDS.iter().any(|c| c.name == name), "missing {name}");
        }
    }
}