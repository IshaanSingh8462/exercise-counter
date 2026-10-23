import { RollingAverage } from './pose.js';

// Thresholds (degrees) used for mode classification. These use SMOOTHED
// (rolling-average) feature values, not raw single-frame readings.
//
// Situps are checked FIRST and take priority over the straight-body check.
// This is the key fix: bent knees are a much stronger and more
// camera-angle-invariant signal for "this is a situp" than a momentary
// shoulder-hip-ankle reading of "straight", so we never want a noisy
// straight-body frame to override clear knee-bend evidence.
const KNEE_BENT_MAX = 155; // knee angle at/below this = clearly bent (situp)
const KNEE_STRAIGHT_MIN = 160; // knee angle at/above this = legs extended (pushup/plank)
const BODY_BENT_MAX = 150; // shoulder-hip-ankle (or shoulder-hip-knee) at/below this = hip folded
const BODY_STRAIGHT_MIN = 155; // shoulder-hip-ankle at/above this = straight body

const ELBOW_VARIANCE_WINDOW = 20; // ~0.5-0.7s of frames at typical webcam fps
const ELBOW_MOVEMENT_STD_THRESHOLD = 6; // degrees of stddev; above = actively moving (pushup)

const SUSTAINED_FRAMES_TO_SWITCH = 8; // frames a candidate mode must win before we actually switch
const SMOOTHING_WINDOW = 5; // frames averaged before thresholds are applied

export class ExerciseClassifier {
  constructor() {
    this.currentMode = 'none';
    this.candidateMode = 'none';
    this.candidateStreak = 0;
    this.elbowHistory = [];

    this.bodyLineAvg = new RollingAverage(SMOOTHING_WINDOW);
    this.hipAvg = new RollingAverage(SMOOTHING_WINDOW);
    this.kneeAvg = new RollingAverage(SMOOTHING_WINDOW);
  }

  reset() {
    this.currentMode = 'none';
    this.candidateMode = 'none';
    this.candidateStreak = 0;
    this.elbowHistory = [];
    this.bodyLineAvg.reset();
    this.hipAvg.reset();
    this.kneeAvg.reset();
  }

  _elbowVariance() {
    if (this.elbowHistory.length < 4) return 0;
    const mean = this.elbowHistory.reduce((a, b) => a + b, 0) / this.elbowHistory.length;
    const variance =
      this.elbowHistory.reduce((sum, v) => sum + (v - mean) ** 2, 0) / this.elbowHistory.length;
    return Math.sqrt(variance);
  }

  /**
   * Feed one frame of features in, get back the stabilized current mode.
   * features: { elbowAngle, hipAngle, kneeAngle, bodyLineAngle } (any may be null)
   */
  update(features) {
    if (!features) {
      // Lost tracking this frame — don't change mode, just skip.
      return this.currentMode;
    }

    const { elbowAngle, hipAngle, kneeAngle, bodyLineAngle } = features;

    if (elbowAngle !== null) {
      this.elbowHistory.push(elbowAngle);
      if (this.elbowHistory.length > ELBOW_VARIANCE_WINDOW) this.elbowHistory.shift();
    }

    const smoothBodyLine = this.bodyLineAvg.push(bodyLineAngle);
    const smoothHip = this.hipAvg.push(hipAngle);
    const smoothKnee = this.kneeAvg.push(kneeAngle);

    let raw = 'none';

    const kneesBent = smoothKnee !== null && smoothKnee <= KNEE_BENT_MAX;
    const kneesStraight = smoothKnee !== null && smoothKnee >= KNEE_STRAIGHT_MIN;
    const hipFolded =
      (smoothBodyLine !== null && smoothBodyLine <= BODY_BENT_MAX) ||
      (smoothHip !== null && smoothHip <= BODY_BENT_MAX);
    const bodyStraight = smoothBodyLine !== null && smoothBodyLine >= BODY_STRAIGHT_MIN;

    // --- Situp check first: bent knees + some hip fold is a strong,
    // distinctive signature that shouldn't be overridden by a noisy
    // straight-body reading. ---
    if (kneesBent && hipFolded) {
      raw = 'situp';
    } else if (kneesStraight && bodyStraight) {
      const moving = this._elbowVariance() >= ELBOW_MOVEMENT_STD_THRESHOLD;
      raw = moving ? 'pushup' : 'plank';
    } else {
      raw = 'none';
    }

    if (raw === this.candidateMode) {
      this.candidateStreak += 1;
    } else {
      this.candidateMode = raw;
      this.candidateStreak = 1;
    }

    // Plank should feel "sticky": once in plank, briefly dropping to 'none'
    // (e.g. a noisy frame) shouldn't instantly kick us out.
    if (this.currentMode === 'plank' && raw === 'none' && this.candidateStreak < SUSTAINED_FRAMES_TO_SWITCH) {
      return this.currentMode;
    }

    if (this.candidateStreak >= SUSTAINED_FRAMES_TO_SWITCH) {
      this.currentMode = this.candidateMode;
    }

    return this.currentMode;
  }
}
