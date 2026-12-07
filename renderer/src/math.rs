//! Tiny column-major 4×4 matrix math for the renderer.
//!
//! Column-major storage (`m[col * 4 + row]`) matches what WGSL `mat4x4`
//! expects straight out of a uniform buffer, so no transposes anywhere.
//! Hand-rolled instead of pulling in a math crate to keep the wasm small.

/// A 4×4 matrix stored column-major: index = `col * 4 + row`.
pub type Mat4 = [f32; 16];

/// Right-handed perspective projection (same conventions as gl-matrix).
pub fn perspective(fovy_radians: f32, aspect: f32, near: f32, far: f32) -> Mat4 {
    let f = 1.0 / (fovy_radians * 0.5).tan();
    let mut m = [0.0f32; 16];
    m[0] = f / aspect;
    m[5] = f;
    m[10] = far / (near - far);
    m[11] = -1.0;
    m[14] = (2.0 * far * near) / (near - far);
    m
}

/// View matrix looking from `eye` at `target` with the given `up` vector.
pub fn look_at(eye: [f32; 3], target: [f32; 3], up: [f32; 3]) -> Mat4 {
    let z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
    let x = normalize(cross(up, z));
    let y = cross(z, x);
    [
        x[0], y[0], z[0], 0.0, // col 0
        x[1], y[1], z[1], 0.0, // col 1
        x[2], y[2], z[2], 0.0, // col 2
        -dot(x, eye), -dot(y, eye), -dot(z, eye), 1.0, // col 3
    ]
}

/// `a * b` (apply b first, then a), column-major.
pub fn mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0f32; 16];
    for col in 0..4 {
        for row in 0..4 {
            let mut sum = 0.0;
            for k in 0..4 {
                sum += a[k * 4 + row] * b[col * 4 + k];
            }
            out[col * 4 + row] = sum;
        }
    }
    out
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize(v: [f32; 3]) -> [f32; 3] {
    let l = dot(v, v).sqrt().max(1e-9);
    [v[0] / l, v[1] / l, v[2] / l]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity() -> Mat4 {
        [
            1.0, 0.0, 0.0, 0.0, // col 0
            0.0, 1.0, 0.0, 0.0, // col 1
            0.0, 0.0, 1.0, 0.0, // col 2
            0.0, 0.0, 0.0, 1.0, // col 3
        ]
    }

    /// Transform a point (w = 1) and divide by w → normalized device coords.
    fn transform_point(m: &Mat4, p: [f32; 3]) -> [f32; 3] {
        let x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
        let y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
        let z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
        let w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
        let w = if w.abs() < 1e-9 { 1e-9 } else { w };
        [x / w, y / w, z / w]
    }

    #[test]
    fn identity_passes_points_through() {
        let p = transform_point(&identity(), [1.5, -2.0, 3.25]);
        assert_eq!(p, [1.5, -2.0, 3.25]);
    }

    #[test]
    fn look_at_maps_target_to_center() {
        let eye = [0.0, 5.0, 10.0];
        let target = [1.0, 0.5, -2.0];
        let vp = mul(
            &perspective(std::f32::consts::FRAC_PI_4, 1.5, 0.1, 100.0),
            &look_at(eye, target, [0.0, 1.0, 0.0]),
        );
        let ndc = transform_point(&vp, target);
        assert!(ndc[0].abs() < 1e-4, "x centered, got {}", ndc[0]);
        assert!(ndc[1].abs() < 1e-4, "y centered, got {}", ndc[1]);
        assert!(ndc[2] > -1.0 && ndc[2] < 1.0, "z inside frustum, got {}", ndc[2]);
    }

    #[test]
    fn perspective_maps_near_point_inside_frustum() {
        // A point 5 units in front of a camera at the origin looking down -z.
        let vp = perspective(1.0, 1.0, 1.0, 50.0);
        let ndc = transform_point(&vp, [0.0, 0.0, -5.0]);
        assert!(ndc[2] > -1.0 && ndc[2] < 1.0, "got {}", ndc[2]);
        assert!(ndc[0].abs() < 1e-6 && ndc[1].abs() < 1e-6);
    }
}