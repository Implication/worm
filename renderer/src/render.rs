//! wgpu voxel renderer — the heart of issue #3.
//!
//! One instanced draw call renders the whole diorama: every cube (floor,
//! grid lines, border walls, rocks, food, worm segments, eyes, particles) is
//! an *instance* of a single unit-cube mesh, transformed and colored per
//! instance on the CPU. Additional passes draw a fullscreen sky gradient,
//! soft contact-shadow blobs, and the cosmetic soft-FX layer (cloud genera,
//! atmosphere weather, worm auras, scene specials — see `fx`). Lighting is
//! directional + hemisphere
//! ambient + distance fog, all in linear light; the sRGB surface format
//! encodes on present.
//!
//! wgpu 31 notes (verified against the crate source, not memory):
//! - `Instance::new` on wasm short-circuits to a WebGPU-only instance
//!   whenever `navigator.gpu` is *defined* — browsers define it even when no
//!   adapter answers (headless Chrome, GPU blocklists), which would silently
//!   skip the WebGL2 fallback. [`webgpu_adapter_works`] probes
//!   `requestAdapter()` first and only asks for `BROWSER_WEBGPU` when an
//!   adapter actually exists; otherwise the instance is GL-only and wgpu
//!   takes the wgpu-core path that registers the WebGL2 backend.
//! - `Surface::configure(&device, &config)` takes the device as an argument.
//! - `queue.present(surface_texture)` presents (not `SurfaceTexture::present`).
//! - `RenderPass::draw_indexed(indices, base_vertex, instances)` — instances
//!   is a `Range<u32>`.
//! - Descriptors are generic over `Label<'a> = Option<&'a str>`.

use crate::catalog;
use crate::fx;
use crate::game::{Game, DIRS};
use crate::math::{look_at, mul as mat_mul, perspective};
use crate::palette::Palette;
use std::borrow::Cow;
use wgpu::util::{BufferInitDescriptor, DeviceExt};
use wgpu::*;

/// Hard caps for the per-frame instance buffers. The board is 22×16 cells,
/// so a few thousand instances is already generous; the caps keep the
/// buffers (and therefore memory) predictable.
pub const MAX_CUBES: usize = 3072;
pub const MAX_SHADOWS: usize = 512;

const INSTANCE_FLOATS: usize = 12; // pos(3) emissive | scale(3) alpha | color(3) glow/pad
const SHADOW_FLOATS: usize = 8; // cx cz rx rz alpha pad pad pad
// Uniform blocks are vec4-only: every member is 16-byte aligned, so the CPU
// float packing matches naga's struct layout exactly (vec3 members would not).
const UNIFORM_FLOATS: usize = 40; // view_proj(16) cam(4) light(4) lcolor(4) amb(4) fog(4) dens+time(4)
const SKY_UNIFORM_FLOATS: usize = 32; // cam basis(3x4) sky colors(3x4) stars aurora time(4)

const SHADER: &str = r#"
struct Uniforms {
  view_proj: mat4x4<f32>,
  cam_pos: vec4<f32>,
  light_dir: vec4<f32>,
  light_color: vec4<f32>,
  ambient: vec4<f32>,
  fog_color: vec4<f32>,
  // x = fog density, y = time (seconds).
  fog_time: vec4<f32>,
};
@group(0) @binding(0) var<uniform> uni: Uniforms;

// Sky pass uniforms (vec4-only layout).
struct SkyUniforms {
  cam_right: vec4<f32>,   // xyz basis; w unused
  cam_up: vec4<f32>,      // xyz basis; w = tan(fov_y / 2)
  cam_fwd: vec4<f32>,     // xyz basis; w = aspect
  sky_top: vec4<f32>,     // rgb zenith
  sky_horizon: vec4<f32>, // rgb horizon
  sky_stars: vec4<f32>,   // x = star amount 0..1
  sky_aurora: vec4<f32>,  // rgb + w = amount
  sky_time: vec4<f32>,    // x = time (seconds)
};
@group(0) @binding(1) var<uniform> sky_u: SkyUniforms;

fn hash13(p: vec3<f32>) -> f32 {
  return fract(sin(dot(p, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
}

// ---------------------------------------------------------------- cubes ----
struct CubeVOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) world: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) emissive: f32,
};

@vertex
fn vs_cube(
  @location(0) corner: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) pos_em: vec4<f32>,
  @location(3) scale_a: vec4<f32>,
  @location(4) color: vec4<f32>,
) -> CubeVOut {
  var out: CubeVOut;
  let world = corner * scale_a.xyz + pos_em.xyz;
  out.clip = uni.view_proj * vec4<f32>(world, 1.0);
  out.normal = normal;
  out.world = world;
  out.color = color.rgb;
  out.emissive = pos_em.w;
  return out;
}

@fragment
fn fs_cube(in: CubeVOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let ndl = max(dot(n, normalize(uni.light_dir.xyz)), 0.0);
  // Hemisphere ambient: sky-lit from above, dimmer from below.
  let hemi = 0.62 + 0.38 * n.y;
  let lit = uni.ambient.xyz * hemi + uni.light_color.xyz * ndl;
  var rgb = in.color * lit;
  // Emissive instances (food, grid, eyes) blend toward a hot version of
  // their albedo — cheap "bloom" without a post pass.
  rgb = mix(rgb, in.color * 1.25 + vec3<f32>(0.06), in.emissive);
  // Distance fog toward the theme's fog color.
  let dist = distance(in.world, uni.cam_pos.xyz);
  let fog = clamp(1.0 - exp(-uni.fog_time.x * dist), 0.0, 1.0);
  rgb = mix(rgb, uni.fog_color.xyz, fog);
  return vec4<f32>(rgb, 1.0);
}

// --------------------------------------------------------------- shadows ----
struct ShadowVOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) alpha: f32,
};

@vertex
fn vs_quad(
  @location(0) corner: vec2<f32>,
  @location(1) cs: vec4<f32>,
  @location(2) a: vec4<f32>,
) -> ShadowVOut {
  var out: ShadowVOut;
  let world = vec3<f32>(corner.x * cs.z + cs.x, 0.02, corner.y * cs.w + cs.y);
  out.clip = uni.view_proj * vec4<f32>(world, 1.0);
  out.uv = corner;
  out.alpha = a.x;
  return out;
}

@fragment
fn fs_quad(in: ShadowVOut) -> @location(0) vec4<f32> {
  // Soft round blob: alpha falls off toward the quad edge.
  let d = length(in.uv);
  let soft = 1.0 - smoothstep(0.25, 1.0, d);
  return vec4<f32>(vec3<f32>(0.0), in.alpha * soft);
}

// ------------------------------------------------------------------- sky ----
struct SkyVOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vid: u32) -> SkyVOut {
  // Fullscreen triangle: (-1,-1) (3,-1) (-1,3).
  let tri = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  var out: SkyVOut;
  out.clip = vec4<f32>(tri[vid], 0.0, 1.0);
  out.ndc = tri[vid];
  return out;
}

@fragment
fn fs_sky(in: SkyVOut) -> @location(0) vec4<f32> {
  let tan_fov = sky_u.cam_up.w;
  let ray = normalize(
    sky_u.cam_fwd.xyz
      + sky_u.cam_right.xyz * (in.ndc.x * tan_fov * sky_u.cam_fwd.w)
      + sky_u.cam_up.xyz * (in.ndc.y * tan_fov)
  );
  // Vertical gradient: horizon glow into a deeper zenith.
  var col = mix(sky_u.sky_horizon.xyz, sky_u.sky_top.xyz, smoothstep(-0.05, 0.55, ray.y));
  // Below the horizon: fade into ground haze so board and sky meet softly.
  col = mix(col * 0.42, col, smoothstep(-0.4, -0.02, ray.y));
  // Sun/moon glow around the light direction.
  let sd = max(dot(ray, normalize(uni.light_dir.xyz)), 0.0);
  col += uni.light_color.xyz * (pow(sd, 90.0) * 0.30 + pow(sd, 8.0) * 0.05);
  // Stars: hashed cells on the ray sphere, twinkling, above the horizon only.
  if (sky_u.sky_stars.x > 0.003 && ray.y > 0.0) {
    let sp = ray * 140.0;
    let cell = floor(sp);
    let fr = sp - cell - 0.5;
    let hh = hash13(cell);
    let tw = 0.65 + 0.35 * sin(sky_u.sky_time.x * (2.0 + hh * 5.0) + hh * 90.0);
    let s = (1.0 - smoothstep(0.0, 0.12, length(fr))) * step(0.90, hh) * tw;
    col += vec3<f32>(0.85, 0.92, 1.0) * s * sky_u.sky_stars.x * 2.2 * smoothstep(0.0, 0.22, ray.y);
  }
  // Aurora curtains: drifting sine bands high in the sky.
  if (sky_u.sky_aurora.w > 0.003) {
    let t = sky_u.sky_time.x;
    let w = sin(ray.x * 5.0 + t * 0.35 + sin(ray.z * 3.0 - t * 0.22) * 1.8);
    let curtain = smoothstep(0.55, 1.0, w)
      * smoothstep(0.02, 0.30, ray.y)
      * (1.0 - smoothstep(0.45, 0.85, ray.y));
    col += sky_u.sky_aurora.xyz * curtain * sky_u.sky_aurora.w * 0.55;
  }
  return vec4<f32>(col, 1.0);
}

// ------------------------------------------------------------------ soft ----
// Clouds, weather particles, auras and scene specials: same instance layout
// as cubes, drawn premultiplied (alpha over, glow added), no depth write.
struct SoftVOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) world: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) emissive: f32,
  @location(4) alpha: f32,
  @location(5) glow: f32,
};

@vertex
fn vs_soft(
  @location(0) corner: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) pos_em: vec4<f32>,
  @location(3) scale_a: vec4<f32>,
  @location(4) color: vec4<f32>,
) -> SoftVOut {
  var out: SoftVOut;
  let world = corner * scale_a.xyz + pos_em.xyz;
  out.clip = uni.view_proj * vec4<f32>(world, 1.0);
  out.normal = normal;
  out.world = world;
  out.color = color.rgb;
  out.emissive = pos_em.w;
  out.alpha = scale_a.w;
  out.glow = color.w;
  return out;
}

@fragment
fn fs_soft(in: SoftVOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let ndl = max(dot(n, normalize(uni.light_dir.xyz)), 0.0);
  let hemi = 0.62 + 0.38 * n.y;
  let lit = uni.ambient.xyz * hemi + uni.light_color.xyz * ndl;
  var rgb = in.color * lit;
  rgb = mix(rgb, in.color * 1.3 + vec3<f32>(0.08), in.emissive);
  let dist = distance(in.world, uni.cam_pos.xyz);
  let fog = clamp(1.0 - exp(-uni.fog_time.x * dist), 0.0, 1.0);
  rgb = mix(rgb, uni.fog_color.xyz, fog);
  // Additive glow (fireflies, embers, meteors, aurora bands), fog-attenuated.
  rgb += in.color * in.glow * (1.0 - fog);
  let a = clamp(in.alpha, 0.0, 1.0);
  return vec4<f32>(rgb * a, a);
}
"#;

/// Unit cube: 24 vertices (pos + normal), 36 indices. Half-extent 0.5, so an
/// instance's `scale` is the half-size on each axis.
const MESH: [[f32; 6]; 24] = [
    // +Z
    [-0.5, -0.5, 0.5, 0.0, 0.0, 1.0],
    [0.5, -0.5, 0.5, 0.0, 0.0, 1.0],
    [0.5, 0.5, 0.5, 0.0, 0.0, 1.0],
    [-0.5, 0.5, 0.5, 0.0, 0.0, 1.0],
    // -Z
    [0.5, -0.5, -0.5, 0.0, 0.0, -1.0],
    [-0.5, -0.5, -0.5, 0.0, 0.0, -1.0],
    [-0.5, 0.5, -0.5, 0.0, 0.0, -1.0],
    [0.5, 0.5, -0.5, 0.0, 0.0, -1.0],
    // +X
    [0.5, -0.5, 0.5, 1.0, 0.0, 0.0],
    [0.5, -0.5, -0.5, 1.0, 0.0, 0.0],
    [0.5, 0.5, -0.5, 1.0, 0.0, 0.0],
    [0.5, 0.5, 0.5, 1.0, 0.0, 0.0],
    // -X
    [-0.5, -0.5, -0.5, -1.0, 0.0, 0.0],
    [-0.5, -0.5, 0.5, -1.0, 0.0, 0.0],
    [-0.5, 0.5, 0.5, -1.0, 0.0, 0.0],
    [-0.5, 0.5, -0.5, -1.0, 0.0, 0.0],
    // +Y
    [-0.5, 0.5, 0.5, 0.0, 1.0, 0.0],
    [0.5, 0.5, 0.5, 0.0, 1.0, 0.0],
    [0.5, 0.5, -0.5, 0.0, 1.0, 0.0],
    [-0.5, 0.5, -0.5, 0.0, 1.0, 0.0],
    // -Y
    [-0.5, -0.5, -0.5, 0.0, -1.0, 0.0],
    [0.5, -0.5, -0.5, 0.0, -1.0, 0.0],
    [0.5, -0.5, 0.5, 0.0, -1.0, 0.0],
    [-0.5, -0.5, 0.5, 0.0, -1.0, 0.0],
];

const MESH_IDX: [u16; 36] = [
    0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11, 12, 13, 14, 12, 14, 15, 16, 17, 18,
    16, 18, 19, 20, 21, 22, 20, 22, 23,
];

/// Unit quad in the XZ plane (corner.xy ∈ [-1, 1]) for shadow blobs.
const QUAD: [[f32; 2]; 4] = [[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]];
const QUAD_IDX: [u16; 6] = [0, 1, 2, 0, 2, 3];

/// Cell (column, row) → board-centered world XZ. The board spans
/// x ∈ [-11, 11], z ∈ [-8, 8]; cell centers land on half-integers.
#[inline]
pub fn cell_to_world(x: i32, y: i32) -> (f32, f32) {
    (x as f32 - 10.5, y as f32 - 7.5)
}

/// Everything one frame needs: cube instances, shadow instances, uniforms,
/// and the clear color. Built on the CPU (pure function of game state) so
/// the GPU side stays a dumb instanced draw.
pub struct Frame {
    pub cubes: Vec<[f32; 12]>,
    pub shadows: Vec<[f32; 8]>,
    /// Soft-pass instances (clouds + weather + aura + specials), fx.rs layout.
    pub soft: Vec<[f32; 12]>,
    pub uniforms: [f32; UNIFORM_FLOATS],
    pub sky_uniforms: [f32; SKY_UNIFORM_FLOATS],
    pub clear: [f32; 3],
}

fn push_cube(
    cubes: &mut Vec<[f32; 12]>,
    pos: [f32; 3],
    scale: [f32; 3],
    color: [f32; 3],
    emissive: f32,
) {
    if cubes.len() >= MAX_CUBES {
        return;
    }
    cubes.push([
        pos[0], pos[1], pos[2], emissive, scale[0], scale[1], scale[2], 1.0, color[0], color[1],
        color[2], 0.0,
    ]);
}

fn push_shadow(shadows: &mut Vec<[f32; 8]>, cx: f32, cz: f32, r: f32, alpha: f32) {
    if shadows.len() >= MAX_SHADOWS {
        return;
    }
    shadows.push([cx, cz, r, r, alpha, 0.0, 0.0, 0.0]);
}

fn scale_color(c: [f32; 3], k: f32) -> [f32; 3] {
    [c[0] * k, c[1] * k, c[2] * k]
}

fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn norm3(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt().max(1e-6);
    [v[0] / l, v[1] / l, v[2] / l]
}

/// Build one frame from the game state. `shake` (0..1) jitters the camera for
/// the death impact; `time_s` drives food bob/pulse.
pub fn build_frame(game: &Game, pal: &Palette, shake: f32, time_s: f32, aspect: f32) -> Frame {
    let mut cubes: Vec<[f32; 12]> = Vec::with_capacity(512);
    let mut shadows: Vec<[f32; 8]> = Vec::with_capacity(96);

    // --- floor slab (slightly lighter than the void; scene ground_mul tints) ---
    let scene = catalog::scene(game.env.scene.as_str());
    let gm = scene.ground_mul;
    let floor = scale_color(pal.grid, 0.42 * gm);
    push_cube(
        &mut cubes,
        [0.0, -0.06, 0.0],
        [11.7, 0.06, 8.2],
        floor,
        0.0,
    );

    // --- grid lines (Tron look; emissive so they read on dark themes) ---
    for c in 0..=crate::game::COLS {
        let x = c as f32 - 11.0;
        push_cube(&mut cubes, [x, 0.004, 0.0], [0.012, 0.004, 8.0], scale_color(pal.grid, gm), 0.45);
    }
    for r in 0..=crate::game::ROWS {
        let z = r as f32 - 8.0;
        push_cube(&mut cubes, [0.0, 0.004, z], [11.0, 0.004, 0.012], scale_color(pal.grid, gm), 0.45);
    }

    // --- border walls ---
    let border_em = 0.3;
    push_cube(&mut cubes, [0.0, 0.6, -8.3], [11.6, 0.6, 0.3], pal.border, border_em);
    push_cube(&mut cubes, [0.0, 0.6, 8.3], [11.6, 0.6, 0.3], pal.border, border_em);
    push_cube(&mut cubes, [-11.6, 0.6, 0.0], [0.3, 0.6, 8.3], pal.border, border_em);
    push_cube(&mut cubes, [11.6, 0.6, 0.0], [0.3, 0.6, 8.3], pal.border, border_em);

    // --- rock pillars ---
    for rock in &game.rocks {
        let (wx, wz) = cell_to_world(rock.x, rock.y);
        push_cube(&mut cubes, [wx, 0.7, wz], [0.5, 0.7, 0.5], pal.rock, 0.08);
        push_shadow(&mut shadows, wx, wz, 0.62, 0.38);
    }

    // --- food (bobs + pulses; strong emissive = cheap bloom) ---
    for food in &game.foods {
        let (wx, wz) = cell_to_world(food.pos.x, food.pos.y);
        let bob = (time_s * 2.2 + food.phase).sin() * 0.09;
        let pulse = 0.26 + 0.05 * (time_s * 2.6 + food.phase).sin();
        push_cube(
            &mut cubes,
            [wx, 0.55 + bob, wz],
            [pulse, pulse, pulse],
            pal.food,
            pal.food_emissive,
        );
        push_shadow(&mut shadows, wx, wz, 0.34, 0.16);
    }

    // --- worm: head + eyes + tapering body ---
    let len = game.worm.len().max(1);
    for (i, seg) in game.worm.iter().enumerate() {
        let (wx, wz) = cell_to_world(seg.x, seg.y);
        if i == 0 {
            // Head: slightly larger, glowing.
            push_cube(&mut cubes, [wx, 0.45, wz], [0.46, 0.45, 0.46], pal.head, 0.55);
            push_shadow(&mut shadows, wx, wz, 0.58, 0.34);
            // Eyes: two tiny white cubes on the face, offset by heading.
            let (dx, dy) = DIRS[game.dir];
            let (fx, fz) = (dx as f32, dy as f32); // world heading
            let (px, pz) = (-fz, fx); // perpendicular
            let white = [1.0f32; 3];
            for side in [-1.0f32, 1.0] {
                let ex = wx + fx * 0.30 + px * 0.17 * side;
                let ez = wz + fz * 0.30 + pz * 0.17 * side;
                push_cube(&mut cubes, [ex, 0.62, ez], [0.075, 0.075, 0.075], white, 1.0);
            }
        } else {
            let frac = i as f32 / len as f32;
            let s = 0.40 - 0.10 * frac;
            let col = scale_color(pal.body, 1.0 - 0.40 * frac);
            push_cube(&mut cubes, [wx, s, wz], [s, s, s], col, 0.30 * (1.0 - frac));
            push_shadow(&mut shadows, wx, wz, s * 1.25, 0.26 * (1.0 - 0.5 * frac));
        }
    }

    // --- voxel-dust particles ---
    for p in &game.particles {
        let s = p.size * (0.4 + 0.6 * p.life);
        push_cube(&mut cubes, p.pos, [s, s, s], p.color, 0.35);
    }

    // --- cosmetic FX: clouds, weather, aura, scene specials (fx.rs) ---
    let theme = catalog::theme(game.env.theme.as_str());
    let atmos = catalog::atmosphere(game.env.atmosphere.as_str());
    let cloud = catalog::cloud(game.env.clouds.as_str());
    let time_def = catalog::time(game.env.time.as_str());
    let mut soft: Vec<[f32; 12]> = Vec::with_capacity(256);
    fx::fill_clouds(cloud, time_s, &mut soft);
    fx::fill_weather(atmos, time_s, &mut soft);
    if let Some(head_seg) = game.worm.first() {
        let (hx, hz) = cell_to_world(head_seg.x, head_seg.y);
        let head = [hx, 0.45, hz];
        fx::fill_aura(&theme.aura, head, time_s, &mut soft);
        fx::fill_specials(scene, head, time_s, &mut soft);
    }

    // --- camera + uniforms ---
    let jitter = |seed: f32| (time_s * 57.0 + seed).sin() * 0.35 * shake;
    let eye = [jitter(0.0), 14.5 + jitter(1.7) * 0.6, 17.0 + jitter(3.1)];
    let target = [0.0, 0.2, 0.5];
    let view = look_at(eye, target, [0.0, 1.0, 0.0]);
    let proj = perspective(44.0f32.to_radians(), aspect, 1.0, 80.0);
    let vp = mat_mul(&proj, &view);

    // Camera basis for the fullscreen sky pass.
    let fwd = norm3([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    let right = norm3(cross3(fwd, [0.0, 1.0, 0.0]));
    let up = cross3(right, fwd);
    let tan_fov = (22.0f32).to_radians().tan();

    let mut uniforms = [0.0f32; UNIFORM_FLOATS];
    uniforms[0..16].copy_from_slice(&vp);
    uniforms[16..20].copy_from_slice(&[eye[0], eye[1], eye[2], 0.0]);
    uniforms[20..24].copy_from_slice(&[pal.light_dir[0], pal.light_dir[1], pal.light_dir[2], 0.0]);
    let lc = scale_color(pal.light_color, 1.25);
    uniforms[24..28].copy_from_slice(&[lc[0], lc[1], lc[2], 0.0]);
    let amb = scale_color(pal.ambient, 1.1);
    uniforms[28..32].copy_from_slice(&[amb[0], amb[1], amb[2], 0.0]);
    uniforms[32..36].copy_from_slice(&[pal.fog[0], pal.fog[1], pal.fog[2], 0.0]);
    uniforms[36] = pal.fog_density;
    uniforms[37] = time_s;

    let sky = fx::resolve_sky(time_def, atmos, cloud, scene, pal);
    let mut sky_u = [0.0f32; SKY_UNIFORM_FLOATS];
    sky_u[0..4].copy_from_slice(&[right[0], right[1], right[2], 0.0]);
    sky_u[4..8].copy_from_slice(&[up[0], up[1], up[2], tan_fov]);
    sky_u[8..12].copy_from_slice(&[fwd[0], fwd[1], fwd[2], aspect]);
    sky_u[12..16].copy_from_slice(&[sky.top[0], sky.top[1], sky.top[2], 0.0]);
    sky_u[16..20].copy_from_slice(&[sky.horizon[0], sky.horizon[1], sky.horizon[2], 0.0]);
    sky_u[20] = sky.stars;
    sky_u[24..27].copy_from_slice(&sky.aurora);
    sky_u[27] = sky.aurora_amt;
    sky_u[28] = time_s;

    Frame {
        cubes,
        shadows,
        soft,
        uniforms,
        sky_uniforms: sky_u,
        clear: pal.bg,
    }
}

/// The GPU side: surface, device, pipelines, buffers. Owns nothing of the
/// game — `render_frame` is fed a prebuilt [`Frame`].
pub struct Gpu {
    surface: Surface<'static>,
    device: Device,
    queue: Queue,
    format: TextureFormat,
    present_mode: PresentMode,
    alpha_mode: CompositeAlphaMode,
    width: u32,
    height: u32,
    pipeline_cubes: RenderPipeline,
    pipeline_shadows: RenderPipeline,
    pipeline_sky: RenderPipeline,
    pipeline_soft: RenderPipeline,
    bind_group: BindGroup,
    mesh_buf: Buffer,
    mesh_idx_buf: Buffer,
    quad_buf: Buffer,
    quad_idx_buf: Buffer,
    cube_inst_buf: Buffer,
    shadow_inst_buf: Buffer,
    soft_inst_buf: Buffer,
    uniform_buf: Buffer,
    sky_uniform_buf: Buffer,
    depth_tex: Texture,
    depth_view: TextureView,
    /// "WebGPU" or "WebGL2" — shown in the engine pill.
    pub backend_name: &'static str,
}

/// Does the browser's WebGPU actually hand out an adapter?
///
/// `navigator.gpu` being *defined* is not enough: headless Chrome and
/// GPU-blocklisted browsers define the API while `requestAdapter()` resolves
/// to null. wgpu treats a defined `navigator.gpu` as "WebGPU works" and
/// skips every other backend, so we probe first and only request
/// `BROWSER_WEBGPU` when an adapter answers — otherwise the instance is
/// GL-only and wgpu registers its WebGL2 fallback.
async fn webgpu_adapter_works() -> bool {
    use wasm_bindgen::JsValue;
    let Some(window) = web_sys::window() else {
        return false;
    };
    let navigator = window.navigator();
    let gpu = js_sys::Reflect::get(&navigator, &JsValue::from_str("gpu"))
        .unwrap_or(JsValue::UNDEFINED);
    if gpu.is_undefined() || gpu.is_null() {
        return false;
    }
    let request = js_sys::Reflect::get(&gpu, &JsValue::from_str("requestAdapter"))
        .unwrap_or(JsValue::UNDEFINED);
    if !request.is_function() {
        return false;
    }
    let func = js_sys::Function::from(request);
    let promise_val = match js_sys::Reflect::apply(&func, &gpu, &js_sys::Array::new()) {
        Ok(v) => v,
        Err(_) => return false,
    };
    let promise = js_sys::Promise::from(promise_val);
    match wasm_bindgen_futures::JsFuture::from(promise).await {
        Ok(adapter) => !adapter.is_null() && !adapter.is_undefined(),
        Err(_) => false,
    }
}

impl Gpu {
    /// Drawing-buffer aspect ratio (width / height), for the camera.
    pub fn aspect(&self) -> f32 {
        self.width as f32 / (self.height as f32).max(1.0)
    }

    /// Create the surface/device/pipelines for a canvas. Async because
    /// `request_adapter`/`request_device` are. Returns a descriptive error
    /// string the UI can surface verbatim.
    pub async fn init(canvas: &web_sys::HtmlCanvasElement) -> Result<Gpu, String> {
        // Only ask for BROWSER_WEBGPU when an adapter actually answers: a
        // defined-but-dead `navigator.gpu` would make wgpu skip the WebGL2
        // fallback entirely (see module docs).
        let mut backends = Backends::GL;
        if webgpu_adapter_works().await {
            backends |= Backends::BROWSER_WEBGPU;
        }
        let instance = Instance::new(InstanceDescriptor {
            backends,
            flags: InstanceFlags::default(),
            memory_budget_thresholds: MemoryBudgetThresholds::default(),
            backend_options: BackendOptions::default(),
            display: None,
        });

        let surface = instance
            .create_surface(SurfaceTarget::Canvas(canvas.clone()))
            .map_err(|e| format!("could not create a surface from the canvas: {e:?}"))?;

        // WebGL2 (GLES backend) strictly requires a compatible surface at
        // adapter-request time, so always pass it.
        let adapter = instance
            .request_adapter(&RequestAdapterOptions {
                power_preference: PowerPreference::LowPower,
                force_fallback_adapter: false,
                compatible_surface: Some(&surface),
                apply_limit_buckets: false,
            })
            .await
            .map_err(|e| {
                format!("no GPU adapter (is WebGPU/WebGL2 enabled?): {e:?}")
            })?;

        let backend_name = match adapter.get_info().backend {
            Backend::BrowserWebGpu => "WebGPU",
            Backend::Gl => "WebGL2",
            _ => "wgpu",
        };

        let (device, queue) = adapter
            .request_device(&DeviceDescriptor {
                label: None,
                required_features: Features::empty(),
                required_limits: Limits::downlevel_webgl2_defaults(),
                default_queue: QueueDescriptor::default(),
                experimental_features: ExperimentalFeatures::default(),
                memory_hints: MemoryHints::default(),
                trace: Trace::default(),
            })
            .await
            .map_err(|e| format!("could not open a device: {e:?}"))?;

        let caps = surface.get_capabilities(&adapter);
        // Bgra8UnormSrgb is the universal WebGPU/WebGL2 surface format; the
        // palette is authored in linear light and the sRGB surface encodes
        // on present.
        let format = if caps
            .formats
            .contains(&TextureFormat::Bgra8UnormSrgb)
        {
            TextureFormat::Bgra8UnormSrgb
        } else {
            caps.formats[0]
        };
        let alpha_mode = if caps
            .alpha_modes
            .contains(&CompositeAlphaMode::Opaque)
        {
            CompositeAlphaMode::Opaque
        } else {
            caps.alpha_modes[0]
        };
        let present_mode = if caps.present_modes.contains(&PresentMode::Immediate) {
            PresentMode::Immediate
        } else {
            caps.present_modes[0]
        };

        let (width, height) = canvas_backing_size(canvas);
        let surface_config = SurfaceConfiguration {
            usage: TextureUsages::RENDER_ATTACHMENT,
            format,
            color_space: SurfaceColorSpace::Auto,
            width,
            height,
            present_mode,
            desired_maximum_frame_latency: 2,
            alpha_mode,
            // Views in the surface format are always allowed; we never need
            // cross-format views.
            view_formats: Vec::new(),
        };
        surface.configure(&device, &surface_config);

        // --- shaders + bind group ---
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("voxel shader"),
            source: ShaderSource::Wgsl(Cow::Borrowed(SHADER)),
        });

        let bind_group_layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("uniform layout"),
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: ShaderStages::VERTEX | ShaderStages::FRAGMENT,
                    ty: BindingType::Buffer {
                        ty: BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Buffer {
                        ty: BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });

        let uniform_buf = device.create_buffer(&BufferDescriptor {
            label: Some("uniforms"),
            size: (UNIFORM_FLOATS * 4) as BufferAddress,
            // COPY_DST: the frame loop refreshes the uniforms every tick via
            // queue.write_buffer, which requires it.
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let sky_uniform_buf = device.create_buffer(&BufferDescriptor {
            label: Some("sky uniforms"),
            size: (SKY_UNIFORM_FLOATS * 4) as BufferAddress,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let bind_group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("uniform group"),
            layout: &bind_group_layout,
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: BindingResource::Buffer(BufferBinding {
                        buffer: &uniform_buf,
                        offset: 0,
                        size: None,
                    }),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: BindingResource::Buffer(BufferBinding {
                        buffer: &sky_uniform_buf,
                        offset: 0,
                        size: None,
                    }),
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("voxel layout"),
            bind_group_layouts: &[Some(&bind_group_layout)],
            immediate_size: 0,
        });

        // --- meshes ---
        // Vertices go to the GPU as little-endian f32 bytes (the wasm target
        // is LE; `to_le_bytes` keeps it explicit and unsafe-free).
        let mut mesh_bytes: Vec<u8> = Vec::with_capacity(MESH.len() * 24);
        for v in MESH {
            for f in v {
                mesh_bytes.extend_from_slice(&f.to_le_bytes());
            }
        }
        let mesh_buf = device.create_buffer_init(&BufferInitDescriptor {
            label: Some("cube mesh"),
            contents: &mesh_bytes,
            usage: BufferUsages::VERTEX,
        });
        let mesh_idx_buf = device.create_buffer_init(&BufferInitDescriptor {
            label: Some("cube indices"),
            contents: &idx_bytes(&MESH_IDX),
            usage: BufferUsages::INDEX,
        });
        let mut quad_bytes: Vec<u8> = Vec::with_capacity(QUAD.len() * 8);
        for v in QUAD {
            for f in v {
                quad_bytes.extend_from_slice(&f.to_le_bytes());
            }
        }
        let quad_buf = device.create_buffer_init(&BufferInitDescriptor {
            label: Some("quad mesh"),
            contents: &quad_bytes,
            usage: BufferUsages::VERTEX,
        });
        let quad_idx_buf = device.create_buffer_init(&BufferInitDescriptor {
            label: Some("quad indices"),
            contents: &idx_bytes(&QUAD_IDX),
            usage: BufferUsages::INDEX,
        });

        // --- dynamic instance buffers ---
        let cube_inst_buf = device.create_buffer(&BufferDescriptor {
            label: Some("cube instances"),
            size: (MAX_CUBES * INSTANCE_FLOATS * 4) as BufferAddress,
            // COPY_DST: rewritten every frame via queue.write_buffer.
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let shadow_inst_buf = device.create_buffer(&BufferDescriptor {
            label: Some("shadow instances"),
            size: (MAX_SHADOWS * SHADOW_FLOATS * 4) as BufferAddress,
            // COPY_DST: rewritten every frame via queue.write_buffer.
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let soft_inst_buf = device.create_buffer(&BufferDescriptor {
            label: Some("soft fx instances"),
            size: (fx::MAX_FX * INSTANCE_FLOATS * 4) as BufferAddress,
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        // --- depth ---
        let (depth_tex, depth_view) = create_depth(&device, width, height);

        // --- pipelines ---
        let pipeline_cubes = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("cubes"),
            layout: Some(&pipeline_layout),
            vertex: VertexState {
                module: &shader,
                entry_point: Some("vs_cube"),
                compilation_options: PipelineCompilationOptions::default(),
                buffers: &[
                    Some(VertexBufferLayout {
                        array_stride: 24,
                        step_mode: VertexStepMode::Vertex,
                        attributes: &[
                            VertexAttribute {
                                format: VertexFormat::Float32x3,
                                offset: 0,
                                shader_location: 0,
                            },
                            VertexAttribute {
                                format: VertexFormat::Float32x3,
                                offset: 12,
                                shader_location: 1,
                            },
                        ],
                    }),
                    Some(VertexBufferLayout {
                        array_stride: (INSTANCE_FLOATS * 4) as u64,
                        step_mode: VertexStepMode::Instance,
                        attributes: &[
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 0,
                                shader_location: 2,
                            },
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 16,
                                shader_location: 3,
                            },
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 32,
                                shader_location: 4,
                            },
                        ],
                    }),
                ],
            },
            primitive: PrimitiveState {
                topology: PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth24Plus,
                depth_write_enabled: Some(true),
                depth_compare: Some(CompareFunction::Less),
                stencil: StencilState::default(),
                bias: DepthBiasState::default(),
            }),
            multisample: MultisampleState::default(),
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some("fs_cube"),
                compilation_options: PipelineCompilationOptions::default(),
                targets: &[Some(ColorTargetState {
                    format,
                    blend: Some(BlendState::REPLACE),
                    write_mask: ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        let pipeline_shadows = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("shadows"),
            layout: Some(&pipeline_layout),
            vertex: VertexState {
                module: &shader,
                entry_point: Some("vs_quad"),
                compilation_options: PipelineCompilationOptions::default(),
                buffers: &[
                    Some(VertexBufferLayout {
                        array_stride: 8,
                        step_mode: VertexStepMode::Vertex,
                        attributes: &[VertexAttribute {
                            format: VertexFormat::Float32x2,
                            offset: 0,
                            shader_location: 0,
                        }],
                    }),
                    Some(VertexBufferLayout {
                        array_stride: (SHADOW_FLOATS * 4) as u64,
                        step_mode: VertexStepMode::Instance,
                        attributes: &[
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 0,
                                shader_location: 1,
                            },
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 16,
                                shader_location: 2,
                            },
                        ],
                    }),
                ],
            },
            primitive: PrimitiveState {
                topology: PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: PolygonMode::Fill,
                conservative: false,
            },
            // Shadows depth-test against the cubes/floor but never write
            // depth, and blend as a darkening overlay.
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth24Plus,
                depth_write_enabled: Some(false),
                depth_compare: Some(CompareFunction::Less),
                stencil: StencilState::default(),
                bias: DepthBiasState::default(),
            }),
            multisample: MultisampleState::default(),
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some("fs_quad"),
                compilation_options: PipelineCompilationOptions::default(),
                targets: &[Some(ColorTargetState {
                    format,
                    blend: Some(BlendState {
                        color: BlendComponent {
                            src_factor: BlendFactor::One,
                            dst_factor: BlendFactor::OneMinusSrcAlpha,
                            operation: BlendOperation::Add,
                        },
                        alpha: BlendComponent {
                            src_factor: BlendFactor::One,
                            dst_factor: BlendFactor::OneMinusSrcAlpha,
                            operation: BlendOperation::Add,
                        },
                    }),
                    write_mask: ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        // Fullscreen sky: no vertex/index buffers, drawn first, depth test
        // off (it paints the clear color region behind everything).
        let pipeline_sky = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("sky"),
            layout: Some(&pipeline_layout),
            vertex: VertexState {
                module: &shader,
                entry_point: Some("vs_sky"),
                compilation_options: PipelineCompilationOptions::default(),
                buffers: &[],
            },
            primitive: PrimitiveState::default(),
            // The sky draws inside the world pass, so its depth state must match
            // the pass's Depth24Plus attachment — None here is a fatal wgpu
            // validation error even though the sky never writes depth.
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth24Plus,
                depth_write_enabled: Some(false),
                depth_compare: Some(CompareFunction::Always),
                stencil: StencilState::default(),
                bias: DepthBiasState::default(),
            }),
            multisample: MultisampleState::default(),
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some("fs_sky"),
                compilation_options: PipelineCompilationOptions::default(),
                targets: &[Some(ColorTargetState {
                    format,
                    blend: Some(BlendState::REPLACE),
                    write_mask: ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        // Soft FX: premultiplied alpha over, additive glow folded into rgb.
        // Depth-tested against the cubes but never written, so overlapping
        // particles blend instead of z-fighting.
        let pipeline_soft = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("soft fx"),
            layout: Some(&pipeline_layout),
            vertex: VertexState {
                module: &shader,
                entry_point: Some("vs_soft"),
                compilation_options: PipelineCompilationOptions::default(),
                buffers: &[
                    Some(VertexBufferLayout {
                        array_stride: 24,
                        step_mode: VertexStepMode::Vertex,
                        attributes: &[
                            VertexAttribute {
                                format: VertexFormat::Float32x3,
                                offset: 0,
                                shader_location: 0,
                            },
                            VertexAttribute {
                                format: VertexFormat::Float32x3,
                                offset: 12,
                                shader_location: 1,
                            },
                        ],
                    }),
                    Some(VertexBufferLayout {
                        array_stride: (INSTANCE_FLOATS * 4) as u64,
                        step_mode: VertexStepMode::Instance,
                        attributes: &[
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 0,
                                shader_location: 2,
                            },
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 16,
                                shader_location: 3,
                            },
                            VertexAttribute {
                                format: VertexFormat::Float32x4,
                                offset: 32,
                                shader_location: 4,
                            },
                        ],
                    }),
                ],
            },
            primitive: PrimitiveState {
                topology: PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth24Plus,
                depth_write_enabled: Some(false),
                depth_compare: Some(CompareFunction::Less),
                stencil: StencilState::default(),
                bias: DepthBiasState::default(),
            }),
            multisample: MultisampleState::default(),
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some("fs_soft"),
                compilation_options: PipelineCompilationOptions::default(),
                targets: &[Some(ColorTargetState {
                    format,
                    blend: Some(BlendState {
                        color: BlendComponent {
                            src_factor: BlendFactor::One,
                            dst_factor: BlendFactor::OneMinusSrcAlpha,
                            operation: BlendOperation::Add,
                        },
                        alpha: BlendComponent {
                            src_factor: BlendFactor::One,
                            dst_factor: BlendFactor::OneMinusSrcAlpha,
                            operation: BlendOperation::Add,
                        },
                    }),
                    write_mask: ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        Ok(Gpu {
            surface,
            device,
            queue,
            format,
            present_mode,
            alpha_mode,
            width,
            height,
            pipeline_cubes,
            pipeline_shadows,
            pipeline_sky,
            pipeline_soft,
            bind_group,
            mesh_buf,
            mesh_idx_buf,
            quad_buf,
            quad_idx_buf,
            cube_inst_buf,
            shadow_inst_buf,
            soft_inst_buf,
            uniform_buf,
            sky_uniform_buf,
            depth_tex,
            depth_view,
            backend_name,
        })
    }

    /// Resize the backing store to match the CSS box (device-pixel-ratio
    /// aware, capped at 2× so retina phones don't melt). Recreates the depth
    /// attachment and reconfigures the surface when the size changed.
    pub fn resize(&mut self, canvas: &web_sys::HtmlCanvasElement) {
        let (w, h) = canvas_backing_size(canvas);
        if w == self.width && h == self.height {
            return;
        }
        self.width = w;
        self.height = h;
        let (tex, view) = create_depth(&self.device, w, h);
        self.depth_tex = tex;
        self.depth_view = view;
        self.surface.configure(
            &self.device,
            &SurfaceConfiguration {
                usage: TextureUsages::RENDER_ATTACHMENT,
                format: self.format,
                color_space: SurfaceColorSpace::Auto,
                width: w,
                height: h,
                present_mode: self.present_mode,
                desired_maximum_frame_latency: 2,
                alpha_mode: self.alpha_mode,
                view_formats: Vec::new(),
            },
        );
    }

    /// Draw one frame. Returns false when the surface could not be acquired
    /// (tab hidden, context lost, …) — the app just skips that frame.
    pub fn render_frame(&mut self, frame: &Frame) -> bool {
        let st = match self.surface.get_current_texture() {
            CurrentSurfaceTexture::Success(st) => st,
            _ => return false,
        };
        let view = st.texture.create_view(&TextureViewDescriptor {
            label: None,
            format: None,
            dimension: None,
            usage: None,
            aspect: TextureAspect::All,
            base_mip_level: 0,
            mip_level_count: None,
            base_array_layer: 0,
            array_layer_count: None,
            swizzle: TextureComponentSwizzle::default(),
        });

        // Upload per-frame data.
        let mut uni_bytes = Vec::with_capacity(UNIFORM_FLOATS * 4);
        for f in frame.uniforms {
            uni_bytes.extend_from_slice(&f.to_le_bytes());
        }
        self.queue
            .write_buffer(&self.uniform_buf, 0, &uni_bytes);

        let mut cube_bytes = Vec::with_capacity(frame.cubes.len() * INSTANCE_FLOATS * 4);
        for inst in &frame.cubes {
            for f in inst {
                cube_bytes.extend_from_slice(&f.to_le_bytes());
            }
        }
        self.queue
            .write_buffer(&self.cube_inst_buf, 0, &cube_bytes);

        let mut sky_bytes = Vec::with_capacity(SKY_UNIFORM_FLOATS * 4);
        for f in frame.sky_uniforms {
            sky_bytes.extend_from_slice(&f.to_le_bytes());
        }
        self.queue
            .write_buffer(&self.sky_uniform_buf, 0, &sky_bytes);

        let mut shadow_bytes = Vec::with_capacity(frame.shadows.len() * SHADOW_FLOATS * 4);
        for inst in &frame.shadows {
            for f in inst {
                shadow_bytes.extend_from_slice(&f.to_le_bytes());
            }
        }
        self.queue
            .write_buffer(&self.shadow_inst_buf, 0, &shadow_bytes);

        let mut soft_bytes = Vec::with_capacity(frame.soft.len() * INSTANCE_FLOATS * 4);
        for inst in &frame.soft {
            for f in inst {
                soft_bytes.extend_from_slice(&f.to_le_bytes());
            }
        }
        self.queue
            .write_buffer(&self.soft_inst_buf, 0, &soft_bytes);

        let clear = frame.clear;
        let mut encoder = self.device.create_command_encoder(&CommandEncoderDescriptor {
            label: Some("frame"),
        });
        {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("main"),
                color_attachments: &[Some(RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: Operations {
                        load: LoadOp::Clear(Color {
                            r: clear[0] as f64,
                            g: clear[1] as f64,
                            b: clear[2] as f64,
                            a: 1.0,
                        }),
                        store: StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &self.depth_view,
                    depth_ops: Some(Operations {
                        load: LoadOp::Clear(1.0),
                        store: StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });

            pass.set_bind_group(0, &self.bind_group, &[]);

            // Sky gradient covers the whole target (clear color is its
            // fallback), so it goes first with depth writes off.
            pass.set_pipeline(&self.pipeline_sky);
            pass.draw(0..3, 0..1);

            if !frame.cubes.is_empty() {
                pass.set_pipeline(&self.pipeline_cubes);
                pass.set_vertex_buffer(0, self.mesh_buf.slice(..));
                pass.set_vertex_buffer(1, self.cube_inst_buf.slice(..));
                pass.set_index_buffer(self.mesh_idx_buf.slice(..), IndexFormat::Uint16);
                pass.draw_indexed(0..36, 0, 0..frame.cubes.len() as u32);
            }
            if !frame.shadows.is_empty() {
                pass.set_pipeline(&self.pipeline_shadows);
                pass.set_vertex_buffer(0, self.quad_buf.slice(..));
                pass.set_vertex_buffer(1, self.shadow_inst_buf.slice(..));
                pass.set_index_buffer(self.quad_idx_buf.slice(..), IndexFormat::Uint16);
                pass.draw_indexed(0..6, 0, 0..frame.shadows.len() as u32);
            }
            // Soft FX last: clouds/weather/aura/specials blend over the board.
            if !frame.soft.is_empty() {
                pass.set_pipeline(&self.pipeline_soft);
                pass.set_vertex_buffer(0, self.mesh_buf.slice(..));
                pass.set_vertex_buffer(1, self.soft_inst_buf.slice(..));
                pass.set_index_buffer(self.mesh_idx_buf.slice(..), IndexFormat::Uint16);
                pass.draw_indexed(0..36, 0, 0..frame.soft.len() as u32);
            }
        }
        self.queue.submit(Some(encoder.finish()));
        // wgpu 31 presents through the queue; `st` is consumed here.
        self.queue.present(st);
        true
    }
}

fn create_depth(device: &Device, w: u32, h: u32) -> (Texture, TextureView) {
    let tex = device.create_texture(&TextureDescriptor {
        label: Some("depth"),
        size: Extent3d {
            width: w,
            height: h,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format: TextureFormat::Depth24Plus,
        usage: TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
        texture_binding_view_dimension: None,
    });
    let view = tex.create_view(&TextureViewDescriptor {
        label: None,
        format: None,
        dimension: None,
        usage: None,
        aspect: TextureAspect::All,
        base_mip_level: 0,
        mip_level_count: None,
        base_array_layer: 0,
        array_layer_count: None,
        swizzle: TextureComponentSwizzle::default(),
    });
    (tex, view)
}

/// CSS size × devicePixelRatio (capped at 2), with the fixed 22:16 board
/// aspect so the camera FOV framing is stable across screens.
fn canvas_backing_size(canvas: &web_sys::HtmlCanvasElement) -> (u32, u32) {
    let dpr = canvas
        .owner_document()
        .and_then(|doc| doc.default_view())
        .map(|w| w.device_pixel_ratio())
        .unwrap_or(1.0)
        .min(2.0);
    let css_w = canvas.client_width().max(320) as f64;
    let h = (css_w * 16.0 / 22.0).round() as u32;
    let w = (css_w * dpr).round().max(320.0) as u32;
    (w, (h as f64 * dpr).round().max(233.0) as u32)
}

fn idx_bytes(idx: &[u16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(idx.len() * 2);
    for i in idx {
        out.extend_from_slice(&i.to_le_bytes());
    }
    out
}