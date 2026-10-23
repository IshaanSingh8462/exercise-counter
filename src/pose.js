// Landmark indices from MediaPipe Pose (33-point model)
export const LM = {
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
};

const VISIBILITY_THRESHOLD = 0.5;

/**
 * Angle (in degrees) at point B, formed by A-B-C. Uses x/y/z when present,
 * so this works for both 2D image-space landmarks (z defaults to 0) and
 * MediaPipe's 3D "world landmarks" (metric, camera-perspective-corrected).
 *
 * IMPORTANT: we use world landmarks (see extractFeatures below) specifically
 * because 2D image-space angles get distorted by camera perspective/
 * foreshortening — e.g. a shoulder-hip-ankle angle that's actually ~180
 * in 3D can read as noticeably less (or more) in the flat 2D projection
 * depending on how the body is oriented relative to the camera. That noise
 * was a major cause of situp/pushup misclassification.
 */
export function angleBetween(a, b, c) {
  const ab = { x: a.x - b.x, y: a.y - b.y, z: (a.z || 0) - (b.z || 0) };
  const cb = { x: c.x - b.x, y: c.y - b.y, z: (c.z || 0) - (b.z || 0) };
  const dot = ab.x * cb.x + ab.y * cb.y + ab.z * cb.z;
  const magAB = Math.hypot(ab.x, ab.y, ab.z);
  const magCB = Math.hypot(cb.x, cb.y, cb.z);
  if (magAB === 0 || magCB === 0) return null;
  let cos = dot / (magAB * magCB);
  cos = Math.min(1, Math.max(-1, cos));
  return (Math.acos(cos) * 180) / Math.PI;
}

function visible(lm) {
  return lm && (lm.visibility === undefined || lm.visibility >= VISIBILITY_THRESHOLD);
}

/**
 * Average a metric computed independently on the left and right side,
 * falling back to whichever side is visible if only one is.
 */
function averageSides(leftPoints, rightPoints, fn) {
  const leftOk = leftPoints.every(visible);
  const rightOk = rightPoints.every(visible);
  const leftVal = leftOk ? fn(...leftPoints) : null;
  const rightVal = rightOk ? fn(...rightPoints) : null;

  if (leftVal !== null && rightVal !== null) return (leftVal + rightVal) / 2;
  if (leftVal !== null) return leftVal;
  if (rightVal !== null) return rightVal;
  return null;
}

/**
 * Extract every angle/feature we need for classification and rep counting
 * from a single frame's landmark array.
 *
 * `landmarks` should be MediaPipe's WORLD landmarks (result.worldLandmarks[0]),
 * not the normalized image landmarks — world landmarks carry real (metric,
 * hip-centered) x/y/z, which makes these angles far more stable across
 * camera angles than computing them from 2D image coordinates.
 *
 * Returns null if not enough of the body is visible to compute anything useful.
 */
export function extractFeatures(landmarks) {
  if (!landmarks || landmarks.length < 33) return null;

  const elbowAngle = averageSides(
    [landmarks[LM.LEFT_SHOULDER], landmarks[LM.LEFT_ELBOW], landmarks[LM.LEFT_WRIST]],
    [landmarks[LM.RIGHT_SHOULDER], landmarks[LM.RIGHT_ELBOW], landmarks[LM.RIGHT_WRIST]],
    angleBetween
  );

  // Angle at the hip formed by shoulder-hip-knee: small when folded forward
  // (situp crunch), large (~180) when torso and thigh are in one line.
  const hipAngle = averageSides(
    [landmarks[LM.LEFT_SHOULDER], landmarks[LM.LEFT_HIP], landmarks[LM.LEFT_KNEE]],
    [landmarks[LM.RIGHT_SHOULDER], landmarks[LM.RIGHT_HIP], landmarks[LM.RIGHT_KNEE]],
    angleBetween
  );

  const kneeAngle = averageSides(
    [landmarks[LM.LEFT_HIP], landmarks[LM.LEFT_KNEE], landmarks[LM.LEFT_ANKLE]],
    [landmarks[LM.RIGHT_HIP], landmarks[LM.RIGHT_KNEE], landmarks[LM.RIGHT_ANKLE]],
    angleBetween
  );

  // Angle at the hip formed by shoulder-hip-ankle: measures whole-body
  // straightness. ~180 = straight line (plank/pushup posture).
  const bodyLineAngle = averageSides(
    [landmarks[LM.LEFT_SHOULDER], landmarks[LM.LEFT_HIP], landmarks[LM.LEFT_ANKLE]],
    [landmarks[LM.RIGHT_SHOULDER], landmarks[LM.RIGHT_HIP], landmarks[LM.RIGHT_ANKLE]],
    angleBetween
  );

  if (elbowAngle === null && hipAngle === null && bodyLineAngle === null) {
    return null;
  }

  return { elbowAngle, hipAngle, kneeAngle, bodyLineAngle };
}

/**
 * Small fixed-size rolling average, used to smooth classification features
 * so a single noisy frame can't flip the detected exercise mode.
 */
export class RollingAverage {
  constructor(size = 5) {
    this.size = size;
    this.values = [];
  }

  push(value) {
    if (value === null || value === undefined || Number.isNaN(value)) return this.average();
    this.values.push(value);
    if (this.values.length > this.size) this.values.shift();
    return this.average();
  }

  average() {
    if (this.values.length === 0) return null;
    return this.values.reduce((a, b) => a + b, 0) / this.values.length;
  }

  reset() {
    this.values = [];
  }
}
