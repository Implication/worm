//! Theme palettes + atmosphere. The four director themes map to the same
//! colors the JS client used, extended with lighting/fog settings so themes
//! also change the *mood* (the voxel renderer's answer to "palette + material
//! swaps", per issue #2's design notes).

/// A resolved theme: colors (sRGB 0..1) + lighting/atmosphere uniforms.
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
    pub fn for_theme(name: &str) -> Palette {
        match name {
            "MATRIX" => palette(
                "#040d07",
                "#0b2413",
                "#4ade80",
                "#16a34a",
                "#bef264",
                "#1e3a29",
                "#22c55e",
                // Cool green key light, thick green fog, glowing food.
                [-0.4, -1.0, -0.3],
                "#baffc9",
                "#0c1f12",
                "#06180d",
                0.055,
                1.4,
            ),
            "GARDEN" => palette(
                "#f4f7ee",
                "#e2ebd5",
                "#15803d",
                "#4ade80",
                "#e11d48",
                "#78716c",
                "#16a34a",
                // Bright warm daylight, no fog, barely any glow.
                [-0.5, -1.0, -0.4],
                "#fff6e0",
                "#cfd8c2",
                "#e8eedd",
                0.0,
                0.35,
            ),
            "VOLCANO" => palette(
                "#140906",
                "#2a120c",
                "#fb923c",
                "#dc2626",
                "#facc15",
                "#57534e",
                "#f97316",
                // Hot ember key light from above, smoky fog, glowing food.
                [-0.3, -1.0, -0.2],
                "#ffb27a",
                "#2a1410",
                "#1c0b06",
                0.05,
                1.2,
            ),
            // Default + "CYBER": cool cyan key light, medium fog, neon glow.
            _ => palette(
                "#090d1a",
                "#161e38",
                "#22d3ee",
                "#6366f1",
                "#f43f5e",
                "#475569",
                "#ec4899",
                [-0.45, -1.0, -0.35],
                "#bfe9ff",
                "#141b33",
                "#0a0e1c",
                0.035,
                1.1,
            ),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn palette(
    bg: &str,
    grid: &str,
    head: &str,
    body: &str,
    food: &str,
    rock: &str,
    border: &str,
    light_dir: [f32; 3],
    light_color: &str,
    ambient: &str,
    fog: &str,
    fog_density: f32,
    food_emissive: f32,
) -> Palette {
    fn norm(v: [f32; 3]) -> [f32; 3] {
        let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-6);
        [v[0] / l, v[1] / l, v[2] / l]
    }
    Palette {
        // All colors are stored linear-light: the shader does lighting in
        // linear space and the sRGB surface format encodes on present.
        bg: to_linear(hex(bg)),
        grid: to_linear(hex(grid)),
        head: to_linear(hex(head)),
        body: to_linear(hex(body)),
        food: to_linear(hex(food)),
        rock: to_linear(hex(rock)),
        border: to_linear(hex(border)),
        light_dir: norm(light_dir),
        light_color: to_linear(hex(light_color)),
        ambient: to_linear(hex(ambient)),
        fog: to_linear(hex(fog)),
        fog_density,
        food_emissive,
    }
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

    #[test]
    fn hex_parses() {
        assert_eq!(hex("#22d3ee"), [0x22, 0xd3, 0xee].map(|v| v as f32 / 255.0));
    }

    #[test]
    fn linear_roundtrip_bounds() {
        let lin = to_linear([0.0, 1.0, 0.5]);
        assert_eq!(lin[0], 0.0);
        assert!((lin[1] - 1.0).abs() < 1e-6);
        assert!(lin[2] > 0.0 && lin[2] < 0.5);
    }

    #[test]
    fn all_themes_resolve() {
        for name in ["CYBER", "MATRIX", "GARDEN", "VOLCANO", "WHATEVER"] {
            let p = Palette::for_theme(name);
            assert!(!p.bg.is_empty());
            assert!(p.fog_density >= 0.0);
        }
    }
}