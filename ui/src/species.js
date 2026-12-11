// Species / personality registry (issue #67 — bridges #8 and #9).
//
// Presets are DATA, not code forks: each species is a named behavior warp
// over the shared 12-dim sensor contract (worm#64 v2): danger dims 0-2
// (lethal only), phase dims 3-5, food dims 6-9, drought dim 10, coil dim
// 11. The v1 speed slot (dim 7, a near-constant turbo flag) is gone —
// species speed lives in speedMul. Redesign of the closed PR #11 approach
// on the current pilot foundation — #8 stays open for the full preset/
// race-mode lane; this registry is its ecosystem half.
//
// Two warp surfaces, both pure and deterministic:
//   warpSensors(species, sensors) — per-group sensor gains fed to the pilot
//     (gains floored at 0.05 so a dim can never flip sign or fully mute;
//     values stay >= 0 so nothing inverts).
//   shapeAction(species, probs)   — bounded per-action logit bias applied to
//     the pilot's softmax output (p_k * exp(bias_k), renormalized, argmax).
//     With a zero bias this is byte-identical to the raw argmax, so a
//     neutral species never changes existing behavior.
//
// NPC worms additionally carry `policy` weights (food/safe/glitch/wander +
// target mode) consumed by ecosystem.js — the same registry drives both the
// player-visible warp and the sandbox population, so a species behaves the
// same wherever it lives. `brainVariant` tags the behavior source for the
// #9 A/B telemetry bridge: "pilot-v1" = the embedded wasm MLP (player worm),
// "policy-v1" = the species heuristic policy (NPC worms). Per-species
// apples/sec falls out of ecosystem.js telemetry.
//
// Pure module: no DOM, no three.js — unit-testable under `node --test`.

/**
 * @typedef {Object} SpeciesPolicy
 * @property {number} food    weight of the food-pull term (1/(1+dist) to target)
 * @property {number} safe    weight of the matter-avoidance term (blocked cell / adjacent matter)
 * @property {number} glitch  weight of the phase-zone hunting term (Apex only)
 * @property {number} wander  weight of the seeded-rng jitter term
 * @property {"nearest"|"farthest"} target  which fruit the food term aims at
 */

/**
 * @typedef {Object} Species
 * @property {string} id
 * @property {string} label
 * @property {string} blurb
 * @property {string} color        identification color (NPC worms + HUD chips)
 * @property {string} brainVariant A/B telemetry tag (#9 bridge)
 * @property {"classic-v1"|"autopilot-v2"} pilotBrain which player autopilot net this species drives
 * @property {{ danger: number, food: number }} sensorGain
 * @property {[number, number, number]} actionBias  logit bias: [straight, left, right]
 * @property {number} speedMul     movement cadence multiplier (1 = one cell per tick)
 * @property {number} maxLen       growth cap for NPC worms
 * @property {SpeciesPolicy} policy
 */

/** @type {Record<string, Species>} */
const SPECIES_REGISTRY = {
  // Near-neutral resident: gains of exactly 1.0 and a zero bias make the
  // warp an identity, so the arena default behavior stays byte-compatible
  // with the pre-ecosystem pilot while the warp pipeline is live.
  FORAGER: {
    id: "FORAGER", label: "Forager",
    blurb: "Balanced opener — classic smooth snake movement, steady food pull.",
    color: "#4ade80", brainVariant: "policy-v1", pilotBrain: "classic-v1",
    sensorGain: { danger: 1.0, food: 1.0 },
    actionBias: [0, 0, 0],
    speedMul: 1.0, maxLen: 12,
    policy: { food: 1.0, safe: 0.55, glitch: 0.0, wander: 0.25, target: "nearest" },
  },
  CAUTIOUS: {
    id: "CAUTIOUS", label: "Cautious",
    blurb: "Keeps its distance from matter — slow, safe, deliberate.",
    color: "#38bdf8", brainVariant: "policy-v1", pilotBrain: "classic-v1",
    sensorGain: { danger: 2.1, food: 0.6 },
    // Straight-committing bias: fewer erratic turns near the edge of things.
    actionBias: [0.3, -0.15, -0.15],
    speedMul: 0.6, maxLen: 10,
    policy: { food: 0.55, safe: 2.2, glitch: 0.0, wander: 0.15, target: "nearest" },
  },
  SPRINT: {
    id: "SPRINT", label: "Greedy Sprinter",
    blurb: "All food, all the time — outruns danger it should have respected.",
    color: "#facc15", brainVariant: "policy-v1", pilotBrain: "classic-v1",
    sensorGain: { danger: 0.45, food: 1.9 },
    actionBias: [0.15, 0, 0],
    speedMul: 1.35, maxLen: 16,
    policy: { food: 2.4, safe: 0.12, glitch: 0.0, wander: 0.1, target: "nearest" },
  },
  SCAVENGER: {
    id: "SCAVENGER", label: "Scavenger",
    blurb: "Hunts the distant scraps other worms leave behind.",
    color: "#a3a3a3", brainVariant: "policy-v1", pilotBrain: "classic-v1",
    sensorGain: { danger: 1.15, food: 0.85 },
    actionBias: [0, 0.1, 0.1],
    speedMul: 0.85, maxLen: 11,
    // target "farthest": aims at the most distant fruit in reach (migration
    // scavenging) instead of the nearest — clamped by ecosystem.js.
    policy: { food: 1.1, safe: 0.8, glitch: 0.0, wander: 0.3, target: "farthest" },
  },
  APEX: {
    id: "APEX", label: "Apex Glitch-Eater",
    blurb: "Aggressive 12-dim autopilot brain — zigzags through phase-zone matter.",
    color: "#e879f9", brainVariant: "policy-v1", pilotBrain: "autopilot-v2",
    sensorGain: { danger: 0.7, food: 1.5 },
    actionBias: [0, 0.05, 0.05],
    speedMul: 1.15, maxLen: 18,
    // glitch > 0: bonus for heading INTO blocked (phase-through) cells —
    // in sandbox terrain is food-for-the-eye, and the Apex eats the look.
    policy: { food: 1.6, safe: 0.3, glitch: 1.8, wander: 0.2, target: "nearest" },
  },
};

const SPECIES_IDS = Object.keys(SPECIES_REGISTRY);
/** @type {Record<string, Species>} */
const SPECIES_BY_ID = SPECIES_REGISTRY;

// Sensor-vector group layout (shared 12-dim contract, worm#64 v2 — see
// game.js::computeSensors): 0-2 danger S/L/R (lethal only), 3-5 phase S/L/R
// (phaseable terrain), 6-9 food (fwd/left/right/behind), 10 drought, 11
// coil. The v1 speed slot is gone (species speed = speedMul). Phase,
// drought and coil deliberately carry no warp group: they are the pilot's
// self-state channels, not personality surfaces.
const DANGER_DIMS = [0, 1, 2];
const FOOD_DIMS = [6, 7, 8, 9];
const GAIN_FLOOR = 0.05;

/**
 * The worm species a world runs as its resident personality.
 * Sandbox: deterministic per seed (the world's "native" species — same seed,
 * same resident, reproducible behavior). Arena: the neutral Forager, so the
 * default mode keeps its pre-ecosystem feel.
 * @param {boolean} sandbox
 * @param {number} seed
 * @returns {string} species id
 */
function residentSpeciesFor(sandbox, seed) {
  if (!sandbox) return "FORAGER";
  const s = Math.abs(seed | 0);
  return SPECIES_IDS[s % SPECIES_IDS.length];
}

/**
 * Apply a species' sensor gains to the raw 12-dim v2 vector before the pilot
 * sees it. Pure: returns a fresh array, never mutates the input. Gains are
 * floored (a dim can shrink but never flip or fully mute); food/danger gains
 * may exceed 1 — the pilot's ReLU layers stay monotonic in-range, and the
 * registry caps gains at 2.2 to keep the warp inside sane activation range.
 * Phase (3-5), drought (10) and coil (11) pass through at gain 1.0 — the v1
 * speed slot they would once have warped no longer exists in the contract.
 * @param {Species} species
 * @param {number[]} sensors
 * @returns {number[]}
 */
function warpSensors(species, sensors) {
  const g = species.sensorGain;
  const floor = (v) => Math.max(GAIN_FLOOR, v);
  const out = sensors.slice();
  for (const i of DANGER_DIMS) out[i] = sensors[i] * floor(g.danger);
  for (const i of FOOD_DIMS) out[i] = sensors[i] * floor(g.food);
  return out;
}

/**
 * Bounded action shaping on the pilot's probability output: p'_k ∝
 * p_k · exp(bias_k), then argmax (strict >, lowest index wins ties — the
 * same tie order the wasm/JS-mirror argmax uses). Zero bias ⇒ identical to
 * the raw argmax, so neutral species are behavior-compatible.
 * @param {Species} species
 * @param {number[]} probs softmax probabilities [straight, left, right]
 * @returns {number} action index 0..2
 */
function shapeAction(species, probs) {
  let best = 0, bestP = -1;
  for (let k = 0; k < probs.length; k++) {
    const p = probs[k] * Math.exp(species.actionBias[k] || 0);
    if (p > bestP) { bestP = p; best = k; }
  }
  return best;
}

export {
  SPECIES_REGISTRY, SPECIES_IDS, SPECIES_BY_ID,
  residentSpeciesFor, warpSensors, shapeAction,
};