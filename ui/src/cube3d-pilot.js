// Deterministic f32 inference for the generated CUBE3D 18->24->6 MLP.
import {
  CUBE3D_W1, CUBE3D_B1, CUBE3D_W2, CUBE3D_B2,
  CUBE3D_INPUT, CUBE3D_HIDDEN, CUBE3D_OUTPUT,
} from "./cube3d-weights.js";

const W1 = CUBE3D_W1.map(Math.fround);
const B1 = CUBE3D_B1.map(Math.fround);
const W2 = CUBE3D_W2.map(Math.fround);
const B2 = CUBE3D_B2.map(Math.fround);

/** Run the absolute-direction CUBE3D net with the Python trainer's op order. */
export function runCube3DPilotStep(sensors) {
  if (!Array.isArray(sensors) || sensors.length !== CUBE3D_INPUT) {
    throw new RangeError(`CUBE3D sensors must contain ${CUBE3D_INPUT} values`);
  }
  const x = sensors.map(Math.fround);
  const hidden = new Float32Array(CUBE3D_HIDDEN);
  for (let j = 0; j < CUBE3D_HIDDEN; j++) {
    let a = B1[j];
    for (let i = 0; i < CUBE3D_INPUT; i++) {
      a = Math.fround(a + Math.fround(W1[j * CUBE3D_INPUT + i] * x[i]));
    }
    hidden[j] = a > 0 ? a : 0;
  }
  const logits = new Array(CUBE3D_OUTPUT);
  for (let k = 0; k < CUBE3D_OUTPUT; k++) {
    let a = B2[k];
    for (let j = 0; j < CUBE3D_HIDDEN; j++) {
      a = Math.fround(a + Math.fround(W2[k * CUBE3D_HIDDEN + j] * hidden[j]));
    }
    logits[k] = a;
  }
  let action = 0;
  for (let k = 1; k < CUBE3D_OUTPUT; k++) {
    if (logits[k] > logits[action]) action = k;
  }
  return { action, logits };
}
