import { extractFeatures, LM } from '../pose.js';

const VISIBILITY_THRESHOLD = 0.5;

function ok(lm) {
  return lm && (lm.visibility === undefined || lm.visibility >= VISIBILITY_THRESHOLD);
}

function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: ((a.z || 0) + (b.z || 0)) / 2 };
}

/**
 * How far the torso (shoulder midpoint -> hip midpoint) is tilted away from
 * horizontal, in degrees, using MediaPipe's metric 3D world landmarks.
 *   ~0   = lying/planking flat (torso horizontal)
 *   ~90  = standing upright
 * Horizontal distance uses x AND z, so it works whether the camera sees the
 * body from the side (length along x) or head-on (length along z/depth).
 * Returns null if shoulders/hips aren't all visible.
 */
export function torsoTiltDeg(lms) {
  if (!lms || lms.length < 33) return null;
  const ls = lms[LM.LEFT_SHOULDER];
  const rs = lms[LM.RIGHT_SHOULDER];
  const lh = lms[LM.LEFT_HIP];
  const rh = lms[LM.RIGHT_HIP];
  if (![ls, rs, lh, rh].every(ok)) return null;

  const s = mid(ls, rs);
  const h = mid(lh, rh);
  const dy = Math.abs(s.y - h.y);
  const horiz = Math.hypot(s.x - h.x, s.z - h.z);
  if (dy === 0 && horiz === 0) return null;
  return (Math.atan2(dy, horiz) * 180) / Math.PI;
}

/**
 * Same features the baseline uses (elbow / hip / knee / body-line angles from
 * src/pose.js, unchanged) plus torso tilt. Returns null if no usable pose.
 */
export function extractTabFeatures(worldLandmarks) {
  const base = extractFeatures(worldLandmarks);
  if (!base) return null;
  return { ...base, torsoTiltDeg: torsoTiltDeg(worldLandmarks) };
}
