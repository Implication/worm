//! Theme palettes + world resolution.
//!
//! `catalog.rs` owns the data (themes incl. holidays, times of day,
//! atmospheres, scenes); this module turns catalog entries into the
//! renderer's [`Palette`]. Colors are authored as sRGB hex and stored
//! linear-light, because the shader does all lighting in linear space and
//! the sRGB surface format encodes on present.
//!
//! Two entry points:
//! - [`Palette::for_theme`] — theme only (no sky/light modulation);
//! - [`Palette::for_env`] — the full resolution the frame loop uses:
//!   theme materials + time-of-day sky/light + atmosphere/scene fog.

use crate::catalog;
use crate::game::Env;

/// A resolved theme: colors (sRGB 0..1 → stored linear) + lighting/fog.
#[derive(Clone, Copy)]
pub struct Palette {
    /// Background / clear color.
    pub bg: [f32; 3],
    /// Grid lines on the ground.
    pub grid: [f32; 3],
    /// Worm head.
    pub head: [f32; 3],
    /// Worm body.
    pub body: [f32; 3],
    /// Apples (also the eat-burst dust color).
    pub food: [f32; 3],
    /// Rock pillars.
    pub rock: [f32; 3],
    /// Arena border accent.
    pub border: [f32; 3],
    /// Directional light direction (normalized, pointing from light toward scene).
    pub light_dir: [f32; 3],
    /// Directional light color (linear).
    pub light_color: [f32; 3],
    /// Ambient floor (linear).
    pub ambient: [f32; 3],
    /// Fog color (linear) — atmosphere per theme.
    pub fog: [f32; 3],
    /// Fog density (0 = none).
    pub fog_density: f32,
    /// Apple emissive strength (glow pulse baseline).
    pub food_emissive: f32,
}

impl Palette {
    /// Theme-only palette: materials + the theme's own lighting. No sky or
    /// atmosphere modulation — useful for tests and static previews.
    #[allow(dead_code)] // theme-only resolution; for_env is the wired path.
    pub fn for_theme(name: &str) -> Palette {
        from_theme_def(catalog::theme(name))
    }

    /// Full world resolution: theme materials, time-of-day sky/light rig,
    /// atmosphere + scene fog modulation. This is what the frame loop uses.
    pub fn for_env(env: &Env) -> Palette {
        let t = catalog::theme(env.theme.as_str());
        let time = catalog::time(env.time.as_str());
        let atmos = catalog::atmosphere(env.atmosphere.as_str());
        let scene = catalog::scene(env.scene.as_str());

        let mut p = from_theme_def(t);
        // Sky: the time-of-day sky dominates the clear color; the theme bg
        // keeps a third of the vote so each theme still reads as itself.
        p.bg = lerp3(p.bg, to_linear(hex(time.sky)), 0.65);
        // Light rig: the time of day owns the sun/moon direction; theme and
        // time colors blend, atmosphere scales the ambient floor.
        p.light_dir = norm3(time.light_dir);
        p.light_color = lerp3(p.light_color, to_linear(hex(time.light_color)), 0.6);
        p.ambient = scale3(lerp3(p.ambient, to_linear(hex(time.ambient)), 0.75), atmos.ambient_mul);
        // Fog: theme fog tinted by the time of day; density scaled by the
        // atmosphere (mul + add) and the scene.
        p.fog = lerp3(p.fog, time.fog_tint, time.fog_amt);
        p.fog_density = (p.fog_density * atmos.fog_mul + atmos.fog_add) * scene.fog_mul;
        p
    }
}

fn from_theme_def(t: &catalog::ThemeDef) -> Palette {
    Palette {
        bg: to_linear(hex(t.bg)),
        grid: to_linear(hex(t.grid)),
        head: to_linear(hex(t.head)),
        body: to_linear(hex(t.body)),
        food: to_linear(hex(t.food)),
        rock: to_linear(hex(t.rock)),
        border: to_linear(hex(t.border)),
        light_dir: norm3(t.light_dir),
        light_color: to_linear(hex(t.light_color)),
        ambient: to_linear(hex(t.ambient)),
        fog: to_linear(hex(t.fog)),
        fog_density: t.fog_density,
        food_emissive: t.food_emissive,
    }
}

fn norm3(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-6);
    [v[0] / l, v[1] / l, v[2] / l]
}

fn lerp3(a: [f32; 3], b: [f32; 3], k: f32) -> [f32; 3] {
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

fn scale3(v: [f32; 3], k: f32) -> [f32; 3] {
    [v[0] * k, v[1] * k, v[2] * k]
}

/// "#rrggbb" → sRGB floats (0..1).
pub fn hex(h: &str) -> [f32; 3] {
    let h = h.trim_start_matches('#');
    let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(0) as f32 / 255.0;
    let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(0) as f32 / 255.0;
    let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(0) as f32 / 255.0;
    [r, g, b]
}

/// sRGB → linear light (the shader does all lighting in linear space; the
/// surface format encodes back to sRGB on present).
pub fn to_linear(srgb: [f32; 3]) -> [f32; 3] {
    srgb.map(|c| {
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::{Atmosphere, CloudKind, Scene, Speed, Theme, TimeOfDay, Walls, Obstacles, FoodMode};

    fn env(theme: Theme, time: TimeOfDay, atmos: Atmosphere) -> Env {
        Env {
            speed: Speed::Normal,
            theme,
            walls: Walls::Wrap,
            obstacles: Obstacles::Clear,
            food: FoodMode::Feast,
            atmosphere: atmos,
            scene: Scene::Plaza,
            clouds: CloudKind::Cumulus,
            time,
        }
    }

    #[test]
    fn hex_parses() {
        assert_eq!(hex("#22d3ee"), [0x22, 0xd3, 0xee].map(|v| v as f32 / 255.0));
    }

    #[test]
    fn linear_roundtrip_bounds() {
        let lin = to_linear([0.0, 1.0, 0.5]);
        assert!((lin[1] - 1.0).abs() < 1e-6);
        assert!(lin[2] > 0.0 && lin[2] < 0.5);
    }

    #[test]
    fn all_catalog_themes_resolve() {
        for t in catalog::THEMES {
            let p = Palette::for_theme(t.name);
            assert!(p.fog_density >= 0.0, "{} fog", t.name);
            assert!(p.food_emissive > 0.0, "{} emissive", t.name);
        }
    }

    #[test]
    fn every_theme_time_atmos_combo_is_sane() {
        for t in catalog::THEMES {
            for time in catalog::TIMES {
                for a in catalog::ATMOSPHERES {
                    let theme = Theme::parse(t.name).unwrap();
                    let tod = TimeOfDay::parse(time.name).unwrap();
                    let atm = Atmosphere::parse(a.name).unwrap();
                    let p = Palette::for_env(&env(theme, tod, atm));
                    assert!(p.fog_density >= 0.0);
                    assert!(p.bg.iter().chain(p.ambient.iter()).all(|v| v.is_finite() && *v >= 0.0));
                }
            }
        }
    }

    #[test]
    fn time_of_day_drives_the_sky() {
        let day = Palette::for_env(&env(Theme::Cyber, TimeOfDay::Day, Atmosphere::Clear));
        let night = Palette::for_env(&env(Theme::Cyber, TimeOfDay::Midnight, Atmosphere::Clear));
        let lum = |p: &Palette| p.bg[0] + p.bg[1] + p.bg[2];
        assert!(lum(&day) > lum(&night), "day sky must be brighter than midnight");
    }

    #[test]
    fn atmosphere_thickens_fog() {
        let clear = Palette::for_env(&env(Theme::Garden, TimeOfDay::Day, Atmosphere::Clear));
        let fog = Palette::for_env(&env(Theme::Garden, TimeOfDay::Day, Atmosphere::Fog));
        assert!(fog.fog_density > clear.fog_density);
    }
}