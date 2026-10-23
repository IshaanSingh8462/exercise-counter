// Angle thresholds with hysteresis so noisy frames near a boundary don't
// cause double-counts or missed reps.
const PUSHUP_DOWN_THRESHOLD = 100; // elbow angle below this = at the bottom
const PUSHUP_UP_THRESHOLD = 155; // elbow angle above this = arms extended

// Fixed fallback thresholds, used only until we've observed enough range of
// motion to calibrate adaptively (see SitupCounter below).
const SITUP_UP_THRESHOLD_DEFAULT = 120;
const SITUP_DOWN_THRESHOLD_DEFAULT = 155;

// Sanity bounds for hip-angle readings used in situp range calibration —
// discards obviously-bad landmark readings so a single bad frame can't
// permanently skew the calibrated range.
const HIP_ANGLE_PLAUSIBLE_MIN = 30;
const HIP_ANGLE_PLAUSIBLE_MAX = 180;
const MIN_RANGE_FOR_ADAPTIVE = 25; // degrees of observed motion before we trust the adaptive thresholds

const PLANK_GRACE_MS = 1200; // how long a brief mode dropout is tolerated before pausing the timer

export class PushupCounter {
  constructor() {
    this.count = 0;
    this.stage = 'up'; // 'up' | 'down'
  }

  reset() {
    this.count = 0;
    this.stage = 'up';
  }

  update(elbowAngle) {
    if (elbowAngle === null) return this.count;

    if (elbowAngle <= PUSHUP_DOWN_THRESHOLD) {
      this.stage = 'down';
    } else if (elbowAngle >= PUSHUP_UP_THRESHOLD && this.stage === 'down') {
      this.stage = 'up';
      this.count += 1;
    }
    return this.count;
  }
}

/**
 * Situp counting is ADAPTIVE: rather than one fixed "you must crunch to
 * exactly X degrees" threshold (which misses reps for anyone whose natural
 * range of motion doesn't reach it), this tracks the min/max hip angle
 * you've actually shown during the session and sets the up/down thresholds
 * as a fraction of your own observed range. Falls back to fixed defaults
 * until enough range has been observed to calibrate against.
 */
export class SitupCounter {
  constructor() {
    this.count = 0;
    this.stage = 'down'; // 'down' (lying back) | 'up' (crunched)
    this.minHip = Infinity;
    this.maxHip = -Infinity;
  }

  reset() {
    this.count = 0;
    this.stage = 'down';
    this.minHip = Infinity;
    this.maxHip = -Infinity;
  }

  _thresholds() {
    const range = this.maxHip - this.minHip;
    if (!Number.isFinite(range) || range < MIN_RANGE_FOR_ADAPTIVE) {
      return { up: SITUP_UP_THRESHOLD_DEFAULT, down: SITUP_DOWN_THRESHOLD_DEFAULT };
    }
    // "up" = within the bottom 35% of the observed range (deep in the crunch)
    // "down" = within the top 25% of the observed range (back near lying flat)
    return {
      up: this.minHip + range * 0.35,
      down: this.minHip + range * 0.75,
    };
  }

  update(hipAngle) {
    if (hipAngle === null) return this.count;

    if (hipAngle >= HIP_ANGLE_PLAUSIBLE_MIN && hipAngle <= HIP_ANGLE_PLAUSIBLE_MAX) {
      this.minHip = Math.min(this.minHip, hipAngle);
      this.maxHip = Math.max(this.maxHip, hipAngle);
    }

    const { up, down } = this._thresholds();

    if (hipAngle <= up) {
      this.stage = 'up';
    } else if (hipAngle >= down && this.stage === 'up') {
      this.stage = 'down';
      this.count += 1;
    }
    return this.count;
  }
}

export class PlankTimer {
  constructor() {
    this.elapsedMs = 0;
    this.lastActiveTimestamp = null;
    this.running = false;
  }

  reset() {
    this.elapsedMs = 0;
    this.lastActiveTimestamp = null;
    this.running = false;
  }

  /**
   * Call once per frame with whether the current classified mode is 'plank'
   * and the current timestamp in ms. In live mode this is performance.now();
   * in video-replay mode this should be the video's own currentTime*1000, so
   * the duration reflects actual video-time elapsed rather than wall-clock
   * time (important if replay is run at a non-1x playback speed).
   */
  update(isPlankMode, now) {
    if (isPlankMode) {
      if (this.lastActiveTimestamp !== null) {
        this.elapsedMs += now - this.lastActiveTimestamp;
      }
      this.lastActiveTimestamp = now;
      this.running = true;
      return this.elapsedMs;
    }

    // Not currently classified as plank this frame.
    if (this.running && this.lastActiveTimestamp !== null && now - this.lastActiveTimestamp <= PLANK_GRACE_MS) {
      // Within grace period — keep the clock paused-but-alive, don't reset.
      return this.elapsedMs;
    }

    this.running = false;
    this.lastActiveTimestamp = null;
    return this.elapsedMs;
  }
}
