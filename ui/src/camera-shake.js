// Damped camera shake (worm#199). Pure module: no globals, no timers, no

/**
 * Tuning constants (world units / seconds).
 *
 * MAX_AMPLITUDE 0.14 is ~3× gentler than the old ±0.4 peak and roughly
 * 0.7% of the visible scene height at the default camera distance — a
 * subtle nudge, not a earthquake. DECAY_RATE 4.0 gives a ~1.2 s tail from
 * full strength down to the epsilon snap, matching the 1100 ms death beat.
 */
export const SHAKE = Object.freeze({
  MAX_AMPLITUDE: 0.14,
  DEATH: 0.14,
  DECAY_RATE: 4.0,
  EPSILON: 1e-3,
  // Relative per-axis weights: vertical is softened most (nausea-prone),
  // the horizontal axes carry the recoil.
  AXIS: Object.freeze({ x: 1.0, y: 0.62, z: 0.85 }),
  // Base oscillation frequency per axis (rad/s). Deliberately non-harmonic
  // across axes and against the 0.63× second component so the summed
  // motion never beats into a visible pattern.
  FREQ: Object.freeze({ x: 13.0, y: 17.0, z: 11.0 }),
});

/** Per-axis phase offsets (rad) so the axes start out of step. */
const PHASE = Object.freeze({ x: 0.0, y: 2.1, z: 4.2 });

/**
 * Band-limited unit wobble: two non-harmonic cosine components, |w| <= 1.
 * @param {number} t seconds since the shake phase reset
 * @param {number} f base frequency (rad/s)
 * @param {number} p phase offset (rad)
 * @returns {number} in [-1, 1]
 */
function wave(t, f, p) {
  return 0.75 * Math.cos(f * t + p) + 0.25 * Math.cos(0.63 * f * t + p * 1.7);
}

/**
 * @typedef {Object} ShakeOffset
 * @property {number} x world-unit camera offset on x
 * @property {number} y world-unit camera offset on y
 * @property {number} z world-unit camera offset on z
 */

/**
 * Create a damped camera shaker.
 *
 * @param {{ maxAmplitude?: number, decayRate?: number, epsilon?: number }} [overrides]
 * @returns {{
 *   trigger: (strength?: number) => number,
 *   update: (dt: number, scale?: number) => ShakeOffset,
 *   setReducedMotion: (on: boolean) => void,
 *   reset: () => void,
 *   readonly amplitude: number,
 *   readonly reducedMotion: boolean,
 *   readonly offset: Readonly<ShakeOffset>,
 * }}
 */
export function createCameraShake(overrides = {}) {
  const maxAmplitude = overrides.maxAmplitude ?? SHAKE.MAX_AMPLITUDE;
  const decayRate = overrides.decayRate ?? SHAKE.DECAY_RATE;
  const epsilon = overrides.epsilon ?? SHAKE.EPSILON;

  let amp = 0;      // current shake strength (world-unit envelope)
  let t = 0;       // shake-local clock (advances only while shaking)
  let reduced = false;
  const offset = { x: 0, y: 0, z: 0 };

  /**
   * Add impulse (e.g. on death). Clamped to maxAmplitude so neither a
   * single huge trigger nor a pile-up of small ones can exceed the cap.
   * A no-op under reduced motion.
   * @param {number} [strength] impulse in world units (default SHAKE.DEATH)
   * @returns {number} the resulting amplitude
   */
  function trigger(strength = SHAKE.DEATH) {
    if (reduced || !(strength > 0) || !Number.isFinite(strength)) return amp;
    amp = Math.min(maxAmplitude, amp + strength);
    return amp;
  }

  /**
   * Advance decay + wobble phase by dt and refresh the offset.
   * @param {number} dt seconds since the previous frame
   * @param {number} [scale] owner damping multiplier on the displacement
   *   (1 = full; the renderer passes 0.5 while Observe owns the camera)
   * @returns {ShakeOffset} the offset to apply this frame (reused object)
   */
  function update(dt, scale = 1) {
    if (amp > 0) {
      amp *= Math.exp(-Math.max(0, dt) * decayRate);
      if (amp < epsilon) amp = 0; // snap: no residual offset ever leaks
    }
    if (amp === 0 || reduced) {
      offset.x = 0; offset.y = 0; offset.z = 0;
      return offset;
    }
    t += dt;
    const s = amp * scale;
    offset.x = s * SHAKE.AXIS.x * wave(t, SHAKE.FREQ.x, PHASE.x);
    offset.y = s * SHAKE.AXIS.y * wave(t, SHAKE.FREQ.y, PHASE.y);
    offset.z = s * SHAKE.AXIS.z * wave(t, SHAKE.FREQ.z, PHASE.z);
    return offset;
  }

  /**
   * Hard reduced-motion gate: turning it on zeroes any in-flight shake;
   * while on, trigger() is a no-op and update() returns zero offsets.
   * @param {boolean} on
   */
  function setReducedMotion(on) {
    reduced = !!on;
    if (reduced) { amp = 0; offset.x = 0; offset.y = 0; offset.z = 0; }
  }

  /** Return every axis to rest immediately. */
  function reset() {
    amp = 0; t = 0;
    offset.x = 0; offset.y = 0; offset.z = 0;
  }

  return {
    trigger,
    update,
    setReducedMotion,
    reset,
    get amplitude() { return amp; },
    get reducedMotion() { return reduced; },
    get offset() { return offset; },
  };
}
