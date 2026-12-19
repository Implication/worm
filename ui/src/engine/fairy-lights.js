// Shared geometry and glow batching for the small Christmas lights.
// One sphere geometry serves every bulb, wire and icicle; the halo is a
// separate point batch so the bulbs stay readable at close range.

export function createFairyGeometry(THREE) {
  return new THREE.SphereGeometry(0.5, 8, 6);
}

// Blueprint boxes carry their dimensions directly. Keep an explicit kind on
// newly authored props; the fallback keeps old serialized props useful.
export function fairyPart(box) {
  if (box.fairyKind) return box.fairyKind;
  const sx = Math.abs(box.sx || 0);
  const sy = Math.abs(box.sy || 0);
  const sz = Math.abs(box.sz || 0);
  const lo = Math.min(sx, sy, sz);
  const hi = Math.max(sx, sy, sz);
  if (lo > 0 && hi >= 0.25 && hi / lo >= 8) return "wire";
  if (sy >= 0.18 && sx <= 0.12 && sz <= 0.12 && sy >= sx * 2 && sy >= sz * 2) return "icicle";
  return "bulb";
}

export function createFairyHalo(THREE, capacity = 2048, name = "xmas-fairy-halo") {
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  const geometry = new THREE.BufferGeometry();
  const positionAttribute = new THREE.BufferAttribute(positions, 3);
  const colorAttribute = new THREE.BufferAttribute(colors, 3);
  if (positionAttribute.setUsage) positionAttribute.setUsage(THREE.DynamicDrawUsage);
  if (colorAttribute.setUsage) colorAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", positionAttribute);
  geometry.setAttribute("aColor", colorAttribute);

  const material = new THREE.ShaderMaterial({
    uniforms: { uPixelRatio: { value: 1 } },
    vertexShader: `
      attribute vec3 aColor;
      varying vec3 vColor;
      uniform float uPixelRatio;
      void main() {
        vColor = aColor;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        gl_PointSize = uPixelRatio * (7.0 + 3.0 / max(1.0, -mvPosition.z * 0.08));
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      void main() {
        float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
        float a = smoothstep(1.0, 0.0, d);
        gl_FragColor = vec4(vColor, a * a * 0.55);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.name = name;
  points.frustumCulled = false;

  const scratch = new THREE.Color();
  let cursor = 0;
  const writeColor = (index, color) => {
    scratch.set(color);
    colors[index * 3] = scratch.r;
    colors[index * 3 + 1] = scratch.g;
    colors[index * 3 + 2] = scratch.b;
  };

  return {
    points,
    geometry,
    material,
    get count() { return cursor; },
    begin() { cursor = 0; },
    add(x, y, z, color) {
      if (cursor >= capacity) return -1;
      const index = cursor++;
      positions[index * 3] = x;
      positions[index * 3 + 1] = y;
      positions[index * 3 + 2] = z;
      writeColor(index, color);
      return index;
    },
    setColor(index, color) {
      if (index < 0 || index >= cursor) return;
      writeColor(index, color);
      colorAttribute.needsUpdate = true;
    },
    commit() {
      geometry.setDrawRange(0, cursor);
      positionAttribute.needsUpdate = true;
      colorAttribute.needsUpdate = true;
    },
    clear() {
      cursor = 0;
      geometry.setDrawRange(0, 0);
    },
  };
}
