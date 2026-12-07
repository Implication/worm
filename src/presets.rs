//! Personality presets as declarative data (worm#8).
//!
//! `presets/personalities.json` is the single source of truth: retune a brain,
//! add a fifth personality, or swap warp values by editing JSON — no Rust
//! changes, no code forks. The file is embedded at build time and served
//! verbatim by `GET /api/presets`, so the UI and API always agree.
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

use crate::weights;
use crate::warp::Warp;

/// Embedded at build time; this const IS the shipped preset data.
pub const PRESETS_JSON: &str = include_str!("../presets/personalities.json");

/// A personality's preferred arena, applied when it is selected in the UI.
/// Race mode ignores this: everyone races one shared board.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct World {
    pub speed: String,
    pub theme: String,
    pub walls: String,
    pub obstacles: String,
    pub food: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Preset {
    /// Lowercase slug used in API calls (`/api/presets/<name>`, `/api/step`).
    pub name: String,
    pub label: String,
    /// Hex color for UI chips / race panel rows.
    pub color: String,
    pub summary: String,
    /// Reward-shaping warp: sensor gains + per-action logit bias.
    pub warp: Warp,
    /// Preferred world ("warp preset") applied on selection.
    pub world: World,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PresetFile {
    pub version: u32,
    pub presets: Vec<Preset>,
}

/// Parse + validate the shipped preset data.
pub fn load() -> Result<PresetFile> {
    let file: PresetFile =
        serde_json::from_str(PRESETS_JSON).context("presets/personalities.json is not valid preset data")?;
    validate(&file)?;
    Ok(file)
}

/// Schema + sanity validation. Runs on load, on runtime upserts, and in
/// `GET /api/selftest`.
pub fn validate(file: &PresetFile) -> Result<()> {
    if file.presets.len() < 4 {
        bail!("need at least 4 personality presets, got {}", file.presets.len());
    }
    let mut seen = std::collections::HashSet::new();
    for p in &file.presets {
        if !seen.insert(p.name.clone()) {
            bail!("duplicate preset name {:?}", p.name);
        }
        validate_preset(p)?;
    }
    Ok(())
}

/// Validate a single preset (used for the shipped file and for
/// `POST /api/presets` runtime overrides).
pub fn validate_preset(p: &Preset) -> Result<()> {
    if p.name.is_empty()
        || !p.name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        bail!("preset name {:?} must be a lowercase slug (a-z, 0-9, '-', '_')", p.name);
    }
    if p.label.trim().is_empty() {
        bail!("preset {:?} needs a non-empty label", p.name);
    }
    if !is_hex_color(&p.color) {
        bail!("preset {:?} color {:?} must be #rrggbb", p.name, p.color);
    }
    if p.summary.trim().is_empty() {
        bail!("preset {:?} needs a non-empty summary", p.name);
    }
    validate_warp(p)?;
    validate_world(p)?;
    Ok(())
}

fn validate_warp(p: &Preset) -> Result<()> {
    let w = &p.warp;
    for (field, v) in [("fear", w.fear), ("hunger", w.hunger)] {
        if !v.is_finite() {
            bail!("preset {:?} {}: not a finite number", p.name, field);
        }
        if !(-0.9..=6.0).contains(&v) {
            bail!("preset {:?} {}: {} out of range [-0.9, 6.0]", p.name, field, v);
        }
    }
    for (field, v) in [("bias.straight", w.bias.straight), ("bias.left", w.bias.left), ("bias.right", w.bias.right)] {
        if !v.is_finite() {
            bail!("preset {:?} {}: not a finite number", p.name, field);
        }
        if !(-12.0..=12.0).contains(&v) {
            bail!("preset {:?} {}: {} out of range [-12.0, 12.0]", p.name, field, v);
        }
    }
    Ok(())
}

fn validate_world(p: &Preset) -> Result<()> {
    let w = &p.world;
    for (field, v, allowed) in [
        ("speed", &w.speed, &weights::SPEEDS[..]),
        ("theme", &w.theme, &weights::THEMES[..]),
        ("walls", &w.walls, &weights::WALLS[..]),
        ("obstacles", &w.obstacles, &weights::OBSTACLES[..]),
        ("food", &w.food, &weights::FOODS[..]),
    ] {
        if !allowed.contains(&v.as_str()) {
            bail!("preset {:?} world.{} = {:?} not in {:?}", p.name, field, v, allowed);
        }
    }
    Ok(())
}

fn is_hex_color(c: &str) -> bool {
    c.len() == 7
        && c.starts_with('#')
        && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(name: &str) -> Preset {
        Preset {
            name: name.into(),
            label: name.into(),
            color: "#22d3ee".into(),
            summary: "test preset".into(),
            warp: Warp::default(),
            world: World {
                speed: "NORMAL".into(),
                theme: "CYBER".into(),
                walls: "SOLID".into(),
                obstacles: "CLEAR".into(),
                food: "FEAST".into(),
            },
        }
    }

    #[test]
    fn shipped_file_validates_with_the_four_named_brains() {
        let file = load().expect("shipped presets must be valid");
        assert!(file.presets.len() >= 4);
        for want in ["brave", "cautious", "greedy", "paranoid"] {
            assert!(
                file.presets.iter().any(|p| p.name == want),
                "missing required preset {want}"
            );
        }
    }

    #[test]
    fn fewer_than_four_presets_is_rejected() {
        let mut file = load().unwrap();
        file.presets.truncate(3);
        assert!(validate(&file).is_err());
    }

    #[test]
    fn duplicate_names_are_rejected() {
        let mut file = load().unwrap();
        file.presets.push(sample(&file.presets[0].name));
        assert!(validate(&file).is_err());
    }

    #[test]
    fn bad_world_values_are_rejected() {
        let mut file = load().unwrap();
        file.presets[0].world.walls = "GHOST".into();
        assert!(validate(&file).is_err());
    }

    #[test]
    fn out_of_range_warp_is_rejected() {
        let mut file = load().unwrap();
        file.presets[0].warp.fear = 99.0;
        assert!(validate(&file).is_err());
        file.presets[0].warp.fear = 0.0;
        file.presets[0].warp.bias.straight = f32::NAN;
        assert!(validate(&file).is_err());
    }

    #[test]
    fn bad_names_and_colors_are_rejected() {
        let mut file = load().unwrap();
        file.presets[0].name = "Not A Slug".into();
        assert!(validate(&file).is_err());
        file.presets[0].name = "brave".into();
        file.presets[0].color = "cyan".into();
        assert!(validate(&file).is_err());
    }
}