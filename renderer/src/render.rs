//! wgpu voxel renderer — the heart of issue #3.
//!
//! One instanced draw call renders the whole diorama: every cube (floor,
//! grid lines, border walls, rocks, food, worm segments, eyes, particles) is
//! an *instance* of a single unit-cube mesh, transformed and colored per
//! instance on the CPU. A second, blended pass draws soft contact-shadow
//! blobs under every raised cube. Lighting is directional + hemisphere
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

const INSTANCE_FLOATS: usize = 12; // pos(3) emissive | scale(3) alpha | color(3) pad
const SHADOW_FLOATS: usize = 8; // cx cz rx rz alpha pad pad pad
const UNIFORM_FLOATS: usize = 40; // view_proj(16) cam(3) light(3) lcolor(3) amb(3) fog(3) dens time pad

const SHADER: &str = r#"
struct Uniforms {
  view_proj: mat4x4<f32>,
  cam_pos: vec3<f32>,
  light_dir: vec3<f32>,
  light_color: vec3<f32>,
  ambient: vec3<f32>,
  fog_color: vec3<f32>,
  fog_density: f32,
  time: f32,
};
@group(0) @binding(0) var<uniform> uni: Uniforms;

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
  let ndl = max(dot(n, normalize(uni.light_dir)), 0.0);
  // Hemisphere ambient: sky-lit from above, dimmer from below.
  let hemi = 0.62 + 0.38 * n.y;
  let lit = uni.ambient * hemi + uni.light_color * ndl;
  var rgb = in.color * lit;
  // Emissive instances (food, grid, eyes) blend toward a hot version of
  // their albedo — cheap "bloom" without a post pass.
  rgb = mix(rgb, in.color * 1.25 + vec3<f32>(0.06), in.emissive);
  // Distance fog toward the theme's fog color.
  let dist = distance(in.world, uni.cam_pos);
  let fog = clamp(1.0 - exp(-uni.fog_density * dist), 0.0, 1.0);
  rgb = mix(rgb, uni.fog_color, fog);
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
    pub uniforms: [f32; UNIFORM_FLOATS],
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

/// Build one frame from the game state. `shake` (0..1) jitters the camera for
/// the death impact; `time_s` drives food bob/pulse.
pub fn build_frame(game: &Game, pal: &Palette, shake: f32, time_s: f32, aspect: f32) -> Frame {
    let mut cubes: Vec<[f32; 12]> = Vec::with_capacity(512);
    let mut shadows: Vec<[f32; 8]> = Vec::with_capacity(96);

    // --- floor slab (slightly lighter than the void) ---
    let floor = scale_color(pal.grid, 0.42);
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
        push_cube(&mut cubes, [x, 0.004, 0.0], [0.012, 0.004, 8.0], pal.grid, 0.45);
    }
    for r in 0..=crate::game::ROWS {
        let z = r as f32 - 8.0;
        push_cube(&mut cubes, [0.0, 0.004, z], [11.0, 0.004, 0.012], pal.grid, 0.45);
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

    // --- camera + uniforms ---
    let jitter = |seed: f32| (time_s * 57.0 + seed).sin() * 0.35 * shake;
    let eye = [jitter(0.0), 14.5 + jitter(1.7) * 0.6, 17.0 + jitter(3.1)];
    let target = [0.0, 0.2, 0.5];
    let view = look_at(eye, target, [0.0, 1.0, 0.0]);
    let proj = perspective(44.0f32.to_radians(), aspect, 1.0, 80.0);
    let vp = mat_mul(&proj, &view);

    let mut uniforms = [0.0f32; UNIFORM_FLOATS];
    uniforms[0..16].copy_from_slice(&vp);
    uniforms[16..19].copy_from_slice(&eye);
    uniforms[19..22].copy_from_slice(&pal.light_dir);
    uniforms[22..25].copy_from_slice(&scale_color(pal.light_color, 1.25));
    uniforms[25..28].copy_from_slice(&scale_color(pal.ambient, 1.1));
    uniforms[28..31].copy_from_slice(&pal.fog);
    uniforms[31] = pal.fog_density;
    uniforms[32] = time_s;

    Frame {
        cubes,
        shadows,
        uniforms,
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
    bind_group: BindGroup,
    mesh_buf: Buffer,
    mesh_idx_buf: Buffer,
    quad_buf: Buffer,
    quad_idx_buf: Buffer,
    cube_inst_buf: Buffer,
    shadow_inst_buf: Buffer,
    uniform_buf: Buffer,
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
            entries: &[BindGroupLayoutEntry {
                binding: 0,
                visibility: ShaderStages::VERTEX | ShaderStages::FRAGMENT,
                ty: BindingType::Buffer {
                    ty: BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });

        let uniform_buf = device.create_buffer(&BufferDescriptor {
            label: Some("uniforms"),
            size: (UNIFORM_FLOATS * 4) as BufferAddress,
            // COPY_DST: the frame loop refreshes the uniforms every tick via
            // queue.write_buffer, which requires it.
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let bind_group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("uniform group"),
            layout: &bind_group_layout,
            entries: &[BindGroupEntry {
                binding: 0,
                resource: BindingResource::Buffer(BufferBinding {
                    buffer: &uniform_buf,
                    offset: 0,
                    size: None,
                }),
            }],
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
            bind_group,
            mesh_buf,
            mesh_idx_buf,
            quad_buf,
            quad_idx_buf,
            cube_inst_buf,
            shadow_inst_buf,
            uniform_buf,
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

        let mut shadow_bytes = Vec::with_capacity(frame.shadows.len() * SHADOW_FLOATS * 4);
        for inst in &frame.shadows {
            for f in inst {
                shadow_bytes.extend_from_slice(&f.to_le_bytes());
            }
        }
        self.queue
            .write_buffer(&self.shadow_inst_buf, 0, &shadow_bytes);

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