// Pure pose solver for per-theme resident characters (issue #320). Maps the
// existing resident state/mood + heading + clock to joint rotations; no state
// is written back and nothing here touches the simulation.
import { DIRS } from "../data.js";

function finiteOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Grid heading (0 = +x/right, 1 = +y/down, ...) → three.js yaw (0 faces +z).
 * @param {number} dirIdx
 * @returns {number}
 */
export function castYawForDir(dirIdx) {
  const idx = ((Math.floor(finiteOr(+dirIdx, 0)) % 4) + 4) % 4;
  const d = DIRS[idx];
  return Math.atan2(d.x, d.y);
}

/**
 * @typedef {Object} CastPose
 * @property {number} yaw
 * @property {number} lift        root vertical hop
 * @property {number} bodyY       upper-body offset (negative = crouch)
 * @property {number} bodyPitch
 * @property {number} headYaw
 * @property {number} headPitch
 * @property {number} armLX
 * @property {number} armLZ
 * @property {number} armRX
 * @property {number} armRZ
 * @property {number} legLX
 * @property {number} legRX
 * @property {number} glow        emissive multiplier
 */

/**
 * @param {{ state?: string, mood?: string, dirIdx?: number, t?: number,
 *           reducedMotion?: boolean }} input  `t` in seconds
 * @returns {CastPose}
 */
export function castPose(input) {
  const src = input && typeof input === "object" ? input : {};
  const state = typeof src.state === "string" ? src.state : "IDLE";
  const mood = typeof src.mood === "string" ? src.mood : "CALM";
  const reduced = !!src.reducedMotion;
  const t = reduced ? 0 : finiteOr(+src.t, 0);

  /** @type {CastPose} */
  const pose = {
    yaw: castYawForDir(src.dirIdx),
    lift: 0, bodyY: 0, bodyPitch: 0, headYaw: 0, headPitch: 0,
    armLX: 0, armLZ: 0, armRX: 0, armRZ: 0,
    legLX: 0, legRX: 0, glow: 1,
  };

  if (state === "WANDER") {
    const phase = t * 9;
    const swing = Math.sin(phase);
    pose.legLX = swing * 0.6;
    pose.legRX = -swing * 0.6;
    pose.armLX = -swing * 0.45;
    pose.armRX = swing * 0.45;
    pose.bodyY = Math.abs(Math.cos(phase)) * 0.035;
    pose.bodyPitch = 0.06;
    pose.headPitch = 0.04;
    pose.glow = 1.05;
  } else if (state === "SHELTER") {
    pose.bodyY = -0.2 + Math.sin(t * 24) * 0.008;
    pose.bodyPitch = -0.06;
    pose.armLZ = -2.45;
    pose.armRZ = 2.45;
    pose.armLX = -0.45;
    pose.armRX = -0.45;
    pose.headPitch = 0.18;
    pose.glow = 0.85;
  } else if (state === "INVESTIGATE") {
    pose.headYaw = Math.sin(t * 1.6) * 0.55;
    pose.headPitch = 0.06;
    pose.bodyPitch = 0.05;
    pose.armRX = -1.35;
    pose.armRZ = 0.12;
    pose.glow = 1.25;
  } else if (state === "VISIT") {
    pose.armRZ = 2.3 + Math.sin(t * 7) * 0.28;
    pose.armRX = -0.15;
    pose.headYaw = Math.sin(t * 1.1) * 0.12;
    pose.bodyY = Math.abs(Math.sin(t * 1.7)) * 0.02;
    pose.bodyPitch = 0.02;
    pose.glow = 1.15;
  } else { // IDLE — and the safe default for an unknown state
    pose.bodyY = Math.sin(t * 1.8) * 0.012;
    pose.headYaw = Math.sin(t * 0.7) * 0.08;
    pose.headPitch = -0.03;
    pose.armLX = Math.sin(t * 1.8) * 0.035;
    pose.armRX = -pose.armLX;
    pose.armLZ = -0.14; // heroic sentai stance: arms clear of the suit
    pose.armRZ = 0.14;
    pose.glow = 1 + 0.1 * Math.sin(t * 2.2);
  }

  // Mood overlay (display only, deterministic from the same clock).
  if (mood === "DELIGHTED") {
    if (!reduced) pose.lift = Math.abs(Math.sin(t * 5)) * 0.08;
    pose.glow = Math.max(pose.glow, 1.25);
  } else if (mood === "ALARMED") {
    if (!reduced) pose.bodyY += Math.sin(t * 30) * 0.006;
    pose.glow = Math.min(pose.glow, 1) * (1 + 0.25 * Math.abs(Math.sin(t * 12)));
  } else if (mood === "CURIOUS") {
    pose.headPitch -= 0.08;
  }
  return pose;
}
