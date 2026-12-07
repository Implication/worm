//! Cosmetic FX generation — sky resolution, cloud genera, atmosphere
//! weather, worm auras, and scene specials.
//!
//! Pure CPU math (no wasm/GPU deps), so it stays host-testable; `render.rs`
//! uploads the results through the soft (premultiplied/additive) pass.
//! Everything is a deterministic function of (catalog data, time_s, index) —
//! no simulation state, and nothing here ever touches worm logic.
#![allow(dead_code)] // render.rs (wasm32-only) consumes the rest.

use crate::catalog::{self, AtmosphereDef, AuraDef, CloudDef, SceneDef, TimeDef};
use crate::palette::{hex, to_linear, Palette};

/// Soft-pass instance layout (mirrors render.rs `INSTANCE_FLOATS`):
/// pos(3) emissive | scale(3) alpha | color(3) glow.
pub type Inst = [f32; 12];

/// Hard cap for the soft instance buffer (clouds + weather + aura + specials).
pub const MAX_FX: usize = 1024;

const TAU: f32 = std::f32::consts::TAU;

// ------------------------------------------------------------------ helpers --

fn hash01(seed: u32) -> f32 {
    let mut x = seed.wrapping_mul(0x9e37_79b9) | 1;
    x ^= x >> 15;
    x = x.wrapping_mul(0x2545_f491);
    x ^= x >> 13;
    x = x.wrapping_mul(0x2722_0a95);
    x ^= x >> 16;
    (x & 0x00ff_ffff) as f32 / 0x00ff_ffff as f32
}

/// Stable per-(index, salt) hash in 0..1.
fn h(i: usize, salt: u32) -> f32 {
    hash01(
        (i as u32)
            .wrapping_mul(0x9e37_79b1)
            ^ salt.wrapping_mul(0x85eb_ca6b),
    )
}

fn wrap(v: f32, lo: f32, hi: f32) -> f32 {
    lo + (v - lo).rem_euclid(hi - lo)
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

fn push(out: &mut Vec<Inst>, pos: [f32; 3], scale: [f32; 3], color: [f32; 3], alpha: f32, emissive: f32, glow: f32) {
    if out.len() >= MAX_FX {
        return;
    }
    out.push([
        pos[0], pos[1], pos[2], emissive, scale[0], scale[1], scale[2], alpha, color[0], color[1],
        color[2], glow,
    ]);
}

// ---------------------------------------------------------------------- sky --

/// Resolved sky for the fullscreen gradient pass.
pub struct Sky {
    pub top: [f32; 3],
    pub horizon: [f32; 3],
    /// Star visibility 0..1 (time of day + scene starfield).
    pub stars: f32,
    pub aurora: [f32; 3],
    pub aurora_amt: f32,
}

/// Theme/time/atmosphere/cloud/scene → sky gradient endpoints + star/aurora
/// amounts. Horizon leans on the fog color so the distant horizon plane and
/// the sky meet without a hard seam.
pub fn resolve_sky(
    time: &TimeDef,
    atmos: &AtmosphereDef,
    cloud: &CloudDef,
    scene: &SceneDef,
    pal: &Palette,
) -> Sky {
    let sky = to_linear(hex(time.sky));
    // Zenith: deeper and darker than the horizon, pulled toward the theme bg.
    let mut top = [sky[0] * 0.42 + 0.004, sky[1] * 0.45 + 0.008, sky[2] * 0.55 + 0.02];
    top = lerp3(top, pal.bg, 0.22);
    let mut hor = lerp3(sky, pal.fog, 0.45);
    if atmos.sky_amt > 0.0 {
        top = lerp3(top, atmos.sky_tint, atmos.sky_amt * 0.8);
        hor = lerp3(hor, atmos.sky_tint, atmos.sky_amt);
    }
    // Rain-bearing decks darken and desaturate the whole sky.
    if cloud.rain_hint {
        top = lerp3(scale3(top, 0.55), [0.030, 0.033, 0.040], 0.45);
        hor = lerp3(scale3(hor, 0.60), [0.045, 0.050, 0.060], 0.45);
    }
    let stars = (time.stars + scene.stars * 0.8).clamp(0.0, 1.0);
    let (aurora, aurora_amt) = if atmos.particles == "band" {
        (to_linear(hex(atmos.p_color)), atmos.p_glow)
    } else {
        ([0.0f32; 3], 0.0)
    };
    Sky { top, horizon: hor, stars, aurora, aurora_amt }
}

// ------------------------------------------------------------------- clouds --

const CLOUD_SPAN: f32 = 48.0;

/// One genus → drifting clusters of soft cubes at the deck altitude. Shapes:
/// wispy = thin streaks, puff = rounded blobs, layer = wide slabs,
/// tower/anvil = column + cap.
pub fn fill_clouds(cloud: &CloudDef, time_s: f32, out: &mut Vec<Inst>) {
    if cloud.shape == "none" || cloud.clusters == 0 {
        return;
    }
    let base = to_linear(hex(cloud.color));
    let salt = catalog::CLOUDS.iter().position(|c| c.name == cloud.name).unwrap_or(0) as u32 + 11;
    let half = CLOUD_SPAN / 2.0;
    for ci in 0..cloud.clusters as usize {
        let bx = wrap(h(ci, salt) * CLOUD_SPAN - half + cloud.drift * time_s, -half, half);
        let bz = -26.0 + h(ci, salt + 1) * 30.0;
        let by = cloud.altitude + (h(ci, salt + 2) - 0.5) * 0.8;
        let s = cloud.scale;
        match cloud.shape {
            "wispy" => {
                let n = 3 + (h(ci, salt + 3) * 3.0) as usize;
                for j in 0..n {
                    let ox = (h(ci * 8 + j, salt + 4) - 0.5) * 5.0 * s;
                    let oz = (h(ci * 8 + j, salt + 5) - 0.5) * 1.4 * s;
                    let oy = (h(ci * 8 + j, salt + 6) - 0.5) * 0.3;
                    push(
                        out,
                        [bx + ox, by + oy, bz + oz],
                        [(1.6 + h(ci * 8 + j, salt + 7) * 2.4) * s, 0.12 + h(j, salt + 8) * 0.14, (0.5 + h(j, salt + 9) * 0.7) * s],
                        base,
                        cloud.opacity * 0.45,
                        0.10,
                        0.0,
                    );
                }
            }
            "puff" => {
                let n = 4 + (h(ci, salt + 3) * 4.0) as usize;
                for j in 0..n {
                    let r = 0.7 + h(ci * 8 + j, salt + 4) * 0.9;
                    push(
                        out,
                        [
                            bx + (h(ci * 8 + j, salt + 5) - 0.5) * 2.4 * s * r,
                            by + (h(ci * 8 + j, salt + 6) - 0.35) * 1.1 * s * r,
                            bz + (h(ci * 8 + j, salt + 7) - 0.5) * 1.8 * s * r,
                        ],
                        [r * s, r * s * 0.72, r * s],
                        base,
                        cloud.opacity * 0.70,
                        0.08,
                        0.0,
                    );
                }
            }
            "layer" => {
                for j in 0..2 {
                    push(
                        out,
                        [bx + (h(ci * 8 + j, salt + 4) - 0.5) * 3.0 * s, by + (j as f32 - 0.5) * 0.35, bz + (h(ci * 8 + j, salt + 5) - 0.5) * 2.0 * s],
                        [(3.5 + h(ci * 8 + j, salt + 6) * 3.0) * s, 0.22 + h(j, salt + 7) * 0.2, (2.2 + h(j, salt + 8) * 1.6) * s],
                        base,
                        cloud.opacity * 0.55,
                        0.08,
                        0.0,
                    );
                }
            }
            // tower | anvil — a rising column capped by a wide anvil slab.
            _ => {
                for j in 0..3 {
                    let w = (0.9 + j as f32 * 0.35) * s;
                    push(
                        out,
                        [bx + (h(ci * 8 + j, salt + 4) - 0.5) * 0.6 * s, by + j as f32 * 1.1 * s, bz],
                        [w, 0.75 * s, w],
                        base,
                        cloud.opacity * 0.75,
                        0.06,
                        0.0,
                    );
                }
                push(
                    out,
                    [bx, by + 3.1 * s, bz],
                    [2.8 * s, 0.3 * s, 1.9 * s],
                    base,
                    cloud.opacity * 0.65,
                    0.06,
                    0.0,
                );
            }
        }
    }
}

// ------------------------------------------------------------------ weather --

/// Particle volume above/around the board (world units).
const WX: f32 = 16.0;
const WZ: f32 = 13.0;
const WY: f32 = 13.0;

/// One atmosphere → its particle weather, per the catalog `particles`
/// behavior. Streaks fall stretched, flakes sway, embers rise and flicker,
/// fireflies pulse additively, meteors streak in cycles, aurora bands drift
/// high behind the board.
pub fn fill_weather(atmos: &AtmosphereDef, time_s: f32, out: &mut Vec<Inst>) {
    if atmos.particles == "none" || atmos.p_count == 0 {
        return;
    }
    let col = to_linear(hex(atmos.p_color));
    let n = (atmos.p_count as usize).min(MAX_FX);
    let glow = atmos.p_glow;
    match atmos.particles {
        "streak" | "drip" => {
            let drip = atmos.particles == "drip";
            let len = atmos.p_size * if drip { 2.5 } else { 8.0 };
            for i in 0..n {
                let v = 0.7 + 0.6 * h(i, 21);
                let x = wrap(h(i, 22) * 2.0 * WX - WX + (if drip { 0.0 } else { 0.6 * time_s }), -WX, WX);
                let y = wrap(h(i, 23) * WY - atmos.p_speed * v * time_s, 0.05, WY);
                let z = h(i, 24) * 2.0 * WZ - WZ;
                push(out, [x, y, z], [atmos.p_size * 0.6, len * v, atmos.p_size * 0.6], col, 0.45, 0.15, glow * 0.4);
            }
        }
        "flake" => {
            for i in 0..n {
                let ph = h(i, 31) * TAU;
                let sway_x = (time_s * 1.3 + ph).sin() * 0.55;
                let sway_z = (time_s * 0.9 + ph * 1.7).cos() * 0.4;
                let x = wrap(h(i, 32) * 2.0 * WX - WX + sway_x, -WX, WX);
                let y = wrap(h(i, 33) * WY - atmos.p_speed * (0.5 + 0.5 * h(i, 34)) * time_s, 0.05, WY);
                let z = wrap(h(i, 35) * 2.0 * WZ - WZ + sway_z, -WZ, WZ);
                let s = atmos.p_size * (0.75 + 0.5 * h(i, 36));
                push(out, [x, y, z], [s, s * 0.8, s], col, 0.85, 0.3, glow * 0.3);
            }
        }
        "rise" => {
            for i in 0..n {
                let ph = h(i, 41) * TAU;
                let x = h(i, 42) * 2.0 * WX - WX + (time_s * 0.4 + ph).sin() * 0.5;
                let y = wrap(h(i, 43) * 9.0 + atmos.p_speed * (0.6 + 0.8 * h(i, 44)) * time_s, 0.1, 9.5);
                let z = h(i, 45) * 2.0 * WZ - WZ;
                let s = atmos.p_size * (0.7 + 0.6 * h(i, 46));
                let flick = 0.6 + 0.4 * (time_s * 7.0 + ph * 3.0).sin();
                push(out, [x, y, z], [s, s, s], col, 0.8, 0.5 + 0.5 * flick, glow);
            }
        }
        "swirl" => {
            for i in 0..n {
                let ph = h(i, 51) * TAU;
                let x = wrap(h(i, 52) * 2.0 * WX - WX + (time_s * 0.8 + ph).sin() * 1.3, -WX, WX);
                let y = wrap(h(i, 53) * 11.0 - atmos.p_speed * (0.4 + 0.6 * h(i, 54)) * time_s, 0.1, 11.0);
                let z = wrap(h(i, 55) * 2.0 * WZ - WZ + (time_s * 0.6 + ph * 1.4).cos() * 1.1, -WZ, WZ);
                let s = atmos.p_size;
                push(out, [x, y, z], [s, s * 0.35, s * 0.75], col, 0.8, 0.25, glow * 0.25);
            }
        }
        "mote" => {
            if glow >= 0.5 {
                // Fireflies: small pulsing additive lights low over the board.
                for i in 0..n {
                    let ph = h(i, 61) * TAU;
                    let x = h(i, 62) * 2.0 * WX - WX + (time_s * 0.3 + ph).sin() * 2.2;
                    let y = 0.4 + h(i, 63) * 2.6 + (time_s * 0.7 + ph * 2.0).sin() * 0.45;
                    let z = h(i, 64) * 2.0 * WZ - WZ + (time_s * 0.25 + ph * 1.3).cos() * 1.8;
                    let pulse = ((time_s * 2.4 + ph * 4.0).sin().max(0.0)).powi(2);
                    let s = atmos.p_size * (0.8 + 0.5 * h(i, 65));
                    push(out, [x, y, z], [s, s, s], col, 1.0, 1.0, glow * (0.3 + 0.7 * pulse));
                }
            } else {
                // Fog banks: big, very translucent drifting slabs.
                for i in 0..n {
                    let x = wrap(h(i, 66) * 2.0 * WX - WX + time_s * 0.25, -WX, WX);
                    let y = 0.5 + h(i, 67) * 3.5 + (time_s * 0.3 + h(i, 68) * TAU).sin() * 0.3;
                    let z = h(i, 69) * 2.0 * WZ - WZ;
                    let s = atmos.p_size * (0.8 + 0.6 * h(i, 70));
                    push(out, [x, y, z], [s * 1.6, s * 0.5, s], col, 0.10 + 0.06 * h(i, 71), 0.05, 0.0);
                }
            }
        }
        "debris" => {
            if glow >= 0.5 {
                // Lava rain: fast glowing chunks falling.
                for i in 0..n {
                    let x = h(i, 81) * 2.0 * WX - WX;
                    let y = wrap(h(i, 82) * (WY + 4.0) - atmos.p_speed * (0.8 + 0.4 * h(i, 83)) * time_s, 0.1, WY + 4.0);
                    let z = h(i, 84) * 2.0 * WZ - WZ;
                    let s = atmos.p_size * (0.6 + 0.7 * h(i, 85));
                    push(out, [x, y, z], [s, s * 1.4, s], col, 0.9, 1.0, glow);
                }
            } else {
                // Hurricane: chunks orbiting the board in a gale.
                for i in 0..n {
                    let ph = h(i, 86) * TAU;
                    let r = 4.0 + h(i, 87) * 10.0;
                    let a = ph + time_s * atmos.p_speed * 0.22;
                    let x = a.cos() * r;
                    let z = a.sin() * r * 0.75;
                    let y = 0.5 + h(i, 88) * 5.0 + (time_s * 2.0 + ph * 3.0).sin() * 0.8;
                    let s = atmos.p_size * (0.5 + 0.8 * h(i, 89));
                    push(out, [x, y, z], [s, s, s], col, 0.85, 0.1, 0.0);
                }
            }
        }
        "spark" => {
            // Meteors: each cycles through a fall; only the visible part draws.
            for i in 0..n {
                let period = 2.5 + 4.0 * h(i, 91);
                let u = ((time_s + h(i, 92) * period) / period) % 1.0;
                if u >= 0.3 {
                    continue;
                }
                let q = u / 0.3;
                let sx = h(i, 93) * 2.0 * WX - WX * 0.6;
                let sy = 10.0 + h(i, 94) * 3.0;
                let sz = h(i, 95) * 2.0 * WZ - WZ * 0.5;
                let travel = 10.0 * q;
                let x = sx - 0.4 * travel;
                let y = sy - travel;
                let z = sz - 0.22 * travel;
                let s = atmos.p_size;
                push(
                    out,
                    [x, y, z],
                    [s * 0.8, s * (3.0 + 5.0 * h(i, 96)), s * 0.8],
                    col,
                    0.9,
                    1.0,
                    glow * (1.0 - 0.7 * q),
                );
            }
        }
        "band" => {
            // Aurora curtains: wide additive bands drifting high behind the
            // board (the sky pass adds a shader-side shimmer too).
            for i in 0..n {
                let x = wrap(h(i, 101) * 2.0 * 22.0 - 22.0 + time_s * 0.4, -22.0, 22.0);
                let y = 9.5 + h(i, 102) * 3.0;
                let z = -20.0 - h(i, 103) * 6.0;
                let shim = 0.5 + 0.5 * (time_s * 0.5 + h(i, 104) * TAU).sin();
                push(
                    out,
                    [x, y, z],
                    [7.0 + h(i, 105) * 6.0, 0.5 + h(i, 106) * 0.5, 0.35],
                    col,
                    0.5,
                    1.0,
                    glow * (0.45 + 0.55 * shim),
                );
            }
        }
        _ => {}
    }
}

// --------------------------------------------------------------------- aura --

/// Theme aura → cosmetic motes swirling/rising/falling around the head.
/// `rate` scales the count (0 = off); kind picks the motion + glow.
pub fn fill_aura(aura: &AuraDef, head: [f32; 3], time_s: f32, out: &mut Vec<Inst>) {
    if aura.rate <= 0.0 {
        return;
    }
    let n = ((aura.rate * 22.0).round() as usize).clamp(1, 18);
    let col = to_linear(hex(aura.color));
    let glowy = matches!(aura.kind, "ember" | "flame" | "spark" | "lantern" | "sparkle" | "digital");
    for i in 0..n {
        let ph = (i as f32 / n as f32) * TAU + time_s * 0.9;
        let r = 0.55 + 0.4 * h(i, 111);
        let s = 0.045 + 0.04 * h(i, 112);
        let (mut x, y, mut z) = match aura.kind {
            "ember" | "flame" | "lantern" | "wisp" => {
                let rise = (time_s * (0.25 + 0.2 * h(i, 113)) + h(i, 114)).fract();
                (
                    head[0] + ph.cos() * r * (0.5 + 0.4 * rise),
                    head[1] - 0.1 + rise * 1.5,
                    head[2] + ph.sin() * r * (0.5 + 0.4 * rise),
                )
            }
            "petal" | "leaf" => {
                let fall = 1.0 - (time_s * 0.22 + h(i, 115)).fract();
                (
                    head[0] + ph.cos() * r + (time_s * 2.0 + ph * 3.0).sin() * 0.12,
                    head[1] - 0.1 + fall * 1.4,
                    head[2] + ph.sin() * r,
                )
            }
            _ => (
                head[0] + ph.cos() * r,
                head[1] + 0.1 + 0.3 * (time_s * 1.7 + i as f32 * 2.1).sin(),
                head[2] + ph.sin() * r,
            ),
        };
        let mut scale = [s, s, s];
        let mut alpha = 0.75;
        let mut emissive = if glowy { 1.0 } else { 0.55 };
        let mut glow = if glowy { 0.75 } else { 0.0 };
        match aura.kind {
            "flame" => scale = [s * 0.7, s * 1.7, s * 0.7],
            "lantern" => {
                scale = [s * 1.5, s * 1.5, s * 1.5];
                glow = 0.9;
            }
            "wisp" => {
                alpha = 0.4;
                glow = 0.3;
                scale = [s * 0.8, s * 1.3, s * 0.8];
            }
            "sparkle" | "spark" => {
                let tw = (time_s * 9.0 + i as f32 * 3.0).sin().max(0.0);
                glow = 0.35 + 0.65 * tw;
                scale = [s * 0.7, s * 0.7, s * 0.7];
            }
            "heart" => {
                let beat = (time_s * 4.0 + i as f32).sin().max(0.0).powi(3);
                scale = [s * (1.0 + 0.4 * beat), s * (1.0 + 0.4 * beat), s * 0.6];
                glow = 0.4;
            }
            "confetti" => {
                scale = [s * (0.6 + h(i, 116)), s * 0.4, s * (0.6 + h(i, 117))];
                emissive = 0.7;
            }
            "frost" => {
                glow = 0.35;
                emissive = 0.8;
            }
            "digital" => {
                // Blink on a coarse grid near the head, matrix-style.
                let gx = head[0] + ph.cos() * r * 2.0;
                let gz = head[2] + ph.sin() * r * 2.0;
                let blink = ((time_s * 3.0 + h(i, 118) * 7.0).fract() > 0.5) as u32;
                emissive = 0.2 + 0.8 * blink as f32;
                glow = 0.5 * blink as f32;
                x = (gx * 2.0).round() * 0.5;
                z = (gz * 2.0).round() * 0.5;
            }
            _ => {}
        }
        let color = if aura.kind == "frost" { lerp3(col, [1.0, 1.0, 1.0], 0.5) } else { col };
        push(out, [x, y, z], scale, color, alpha, emissive, glow);
    }
}

// ----------------------------------------------------------------- specials --

/// Scene worm-special: bubbles rise, startrail sparkles orbit, dust kicks
/// along the ground. All anchored at the head; purely cosmetic.
pub fn fill_specials(scene: &SceneDef, head: [f32; 3], time_s: f32, out: &mut Vec<Inst>) {
    if scene.worm_special == "none" {
        return;
    }
    let accent = to_linear(hex(scene.accent));
    match scene.worm_special {
        "bubbles" => {
            let col = lerp3(accent, [1.0, 1.0, 1.0], 0.45);
            for i in 0..10 {
                let rise = (time_s * 0.4 + h(i, 121)).fract();
                let ph = h(i, 122) * TAU;
                let s = 0.035 + 0.05 * h(i, 123);
                push(
                    out,
                    [head[0] + ph.cos() * (0.25 + 0.4 * h(i, 124)), head[1] + rise * 1.8, head[2] + ph.sin() * (0.25 + 0.4 * h(i, 125))],
                    [s, s, s],
                    col,
                    0.35 * (1.0 - rise * 0.6),
                    0.4,
                    0.0,
                );
            }
        }
        "startrail" => {
            for i in 0..14 {
                let ph = (i as f32 / 14.0) * TAU + time_s * 1.4;
                let r = 0.5 + 0.45 * h(i, 131);
                let tw = (time_s * 5.0 + i as f32 * 2.0).sin().max(0.0);
                let s = 0.03 + 0.03 * tw;
                push(
                    out,
                    [head[0] + ph.cos() * r, head[1] + 0.15 + 0.35 * (time_s * 2.0 + i as f32).sin(), head[2] + ph.sin() * r],
                    [s, s, s],
                    lerp3(accent, [1.0, 1.0, 1.0], 0.3),
                    0.9,
                    1.0,
                    0.5 + 0.5 * tw,
                );
            }
        }
        _ => {
            // dust: low motes kicked up around the head.
            for i in 0..12 {
                let ph = h(i, 141) * TAU;
                let drift = (time_s * 0.5 + ph).sin() * 0.4;
                let s = 0.025 + 0.03 * h(i, 142);
                push(
                    out,
                    [head[0] + ph.cos() * (0.4 + h(i, 143) * 0.8) + drift, 0.06 + h(i, 144) * 0.25, head[2] + ph.sin() * (0.4 + h(i, 145) * 0.8)],
                    [s, s, s],
                    scale3(accent, 0.8),
                    0.5,
                    0.2,
                    0.0,
                );
            }
        }
    }
}

// -------------------------------------------------------------------- tests --

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::{Atmosphere, CloudKind, Scene, Theme, TimeOfDay};
    use crate::palette::Palette;

    fn defs(theme: Theme, time: TimeOfDay, atmos: Atmosphere, scene: Scene, cloud: CloudKind) -> (
        &'static crate::catalog::ThemeDef,
        &'static TimeDef,
        &'static AtmosphereDef,
        &'static SceneDef,
        &'static CloudDef,
    ) {
        (
            catalog::theme(theme.as_str()),
            catalog::time(time.as_str()),
            catalog::atmosphere(atmos.as_str()),
            catalog::scene(scene.as_str()),
            catalog::cloud(cloud.as_str()),
        )
    }

    fn all_finite(v: &[Inst]) {
        for inst in v {
            assert!(inst.iter().all(|f| f.is_finite()), "non-finite instance {inst:?}");
        }
    }

    #[test]
    fn sky_day_brighter_than_midnight() {
        let pal = Palette::for_theme("CYBER");
        let (_, day_t, _, _, _) = defs(Theme::Cyber, TimeOfDay::Day, Atmosphere::Clear, Scene::Plaza, CloudKind::ClearSky);
        let (_, night_t, _, _, _) = defs(Theme::Cyber, TimeOfDay::Midnight, Atmosphere::Clear, Scene::Plaza, CloudKind::ClearSky);
        let day = resolve_sky(day_t, catalog::atmosphere("CLEAR"), catalog::cloud("NONE"), catalog::scene("PLAZA"), &pal);
        let night = resolve_sky(night_t, catalog::atmosphere("CLEAR"), catalog::cloud("NONE"), catalog::scene("PLAZA"), &pal);
        let lum = |s: &Sky| s.top[0] + s.top[1] + s.top[2] + s.horizon[0] + s.horizon[1] + s.horizon[2];
        assert!(lum(&day) > lum(&night), "day sky must out-radiate midnight");
        assert!(day.stars < night.stars);
    }

    #[test]
    fn sky_rain_clouds_darken_and_aurora_only_for_band() {
        let pal = Palette::for_theme("CYBER");
        let cirrus = resolve_sky(catalog::time("DAY"), catalog::atmosphere("CLEAR"), catalog::cloud("CIRRUS"), catalog::scene("PLAZA"), &pal);
        let nimbo = resolve_sky(catalog::time("DAY"), catalog::atmosphere("CLEAR"), catalog::cloud("NIMBOSTRATUS"), catalog::scene("PLAZA"), &pal);
        let lum = |s: &Sky| s.top[0] + s.top[1] + s.top[2];
        assert!(lum(&nimbo) < lum(&cirrus), "rain decks must darken the zenith");
        let aur = resolve_sky(catalog::time("NIGHT"), catalog::atmosphere("AURORA"), catalog::cloud("NONE"), catalog::scene("SPACE"), &pal);
        assert!(aur.aurora_amt > 0.0);
        let clear = resolve_sky(catalog::time("NIGHT"), catalog::atmosphere("CLEAR"), catalog::cloud("NONE"), catalog::scene("PLAZA"), &pal);
        assert_eq!(clear.aurora_amt, 0.0);
        let space = resolve_sky(catalog::time("DAY"), catalog::atmosphere("CLEAR"), catalog::cloud("NONE"), catalog::scene("SPACE"), &pal);
        assert!((space.stars - 0.8).abs() < 1e-3, "space starfield");
    }

    #[test]
    fn clouds_none_empty_and_genera_sane() {
        for c in catalog::CLOUDS {
            let mut out = Vec::new();
            fill_clouds(c, 12.5, &mut out);
            all_finite(&out);
            if c.name == "NONE" {
                assert!(out.is_empty());
                continue;
            }
            assert!(!out.is_empty(), "{} must draw", c.name);
            for inst in &out {
                assert!(inst[7] > 0.0 && inst[7] <= 1.0, "alpha {}", inst[7]);
                assert_eq!(inst[11], 0.0, "clouds never additively glow");
                assert!(inst[1].abs() >= c.altitude - 4.0 && inst[1] <= c.altitude + 7.0, "altitude band");
            }
            assert!(out.len() <= MAX_FX);
        }
    }

    #[test]
    fn clouds_drift_wraps_and_is_deterministic() {
        let c = catalog::cloud("CUMULUS");
        let mut a = Vec::new();
        let mut b = Vec::new();
        fill_clouds(c, 3.0, &mut a);
        fill_clouds(c, 3.0, &mut b);
        assert_eq!(a, b, "same time → same clouds");
        fill_clouds(c, 300.0, &mut a);
        all_finite(&a);
        for inst in &a {
            assert!(inst[0].abs() <= CLOUD_SPAN, "drifted out of span: {}", inst[0]);
        }
    }

    #[test]
    fn weather_clear_empty_and_counts_sane() {
        let mut out = Vec::new();
        fill_weather(catalog::atmosphere("CLEAR"), 5.0, &mut out);
        assert!(out.is_empty());
        let mut snow = Vec::new();
        fill_weather(catalog::atmosphere("SNOW"), 5.0, &mut snow);
        assert_eq!(snow.len(), catalog::atmosphere("SNOW").p_count as usize);
        for a in catalog::ATMOSPHERES {
            let mut v = Vec::new();
            fill_weather(a, 7.25, &mut v);
            all_finite(&v);
            assert!(v.len() <= a.p_count.max(400) as usize, "{} count", a.name);
            for inst in &v {
                assert!(inst[7] >= 0.0 && inst[7] <= 1.0);
                assert!(inst[4].abs() <= 30.0 && inst[5].abs() <= 30.0 && inst[6].abs() <= 30.0, "scale sane");
            }
        }
    }

    #[test]
    fn weather_deterministic() {
        for a in catalog::ATMOSPHERES {
            let mut x = Vec::new();
            let mut y = Vec::new();
            fill_weather(a, 42.0, &mut x);
            fill_weather(a, 42.0, &mut y);
            assert_eq!(x, y, "{} not deterministic", a.name);
        }
    }

    #[test]
    fn aura_rate_zero_off_and_kinds_sane() {
        let head = [1.5, 0.45, -2.0];
        let mut out = Vec::new();
        fill_aura(&AuraDef { color: "#22d3ee", kind: "mote", rate: 0.0 }, head, 3.0, &mut out);
        assert!(out.is_empty(), "rate 0 must be off");
        for t in catalog::THEMES {
            let mut v = Vec::new();
            fill_aura(&t.aura, head, 9.5, &mut v);
            all_finite(&v);
            assert!(!v.is_empty(), "{} aura missing", t.name);
            assert!(v.len() <= 18);
            for inst in &v {
                assert!(inst[0].abs() < head[0].abs() + 4.0 && inst[2].abs() < head[2].abs() + 4.0, "aura anchored near head");
            }
        }
    }

    #[test]
    fn specials_by_scene() {
        let head = [0.0, 0.45, 0.0];
        let mut plaza = Vec::new();
        fill_specials(catalog::scene("PLAZA"), head, 4.0, &mut plaza);
        assert!(plaza.is_empty());
        let mut ocean = Vec::new();
        fill_specials(catalog::scene("OCEAN"), head, 4.0, &mut ocean);
        assert!(!ocean.is_empty(), "ocean bubbles");
        for s in catalog::SCENES {
            let mut v = Vec::new();
            fill_specials(s, head, 11.0, &mut v);
            all_finite(&v);
            assert!(v.len() <= 20);
        }
    }

    #[test]
    fn fx_budget_holds_for_worst_combos() {
        // Worst realistic stack: heavy weather + big cloud deck + aura + specials.
        for (atmos, cloud, scene) in [
            ("SNOWSTORM", "CUMULONIMBUS", "SPACE"),
            ("STORM", "STRATOCUMULUS", "CITY"),
            ("LAVARAIN", "NIMBOSTRATUS", "MOUNTAIN"),
        ] {
            let t = catalog::theme("VOLCANO");
            let mut v = Vec::new();
            fill_clouds(catalog::cloud(cloud), 8.0, &mut v);
            fill_weather(catalog::atmosphere(atmos), 8.0, &mut v);
            fill_aura(&t.aura, [0.0, 0.45, 0.0], 8.0, &mut v);
            fill_specials(catalog::scene(scene), [0.0, 0.45, 0.0], 8.0, &mut v);
            all_finite(&v);
            assert!(v.len() <= MAX_FX, "{atmos}/{cloud}/{scene} → {}", v.len());
        }
    }
}