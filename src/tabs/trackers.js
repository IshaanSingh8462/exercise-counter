import { PushupCounter, SitupCounter, PlankTimer } from '../counters.js';
import { RollingAverage } from '../pose.js';
import { FORM_CONFIG, scoreRep } from './pushupForm.js';

// One tracker per tab. Each one only knows about ITS exercise — there is no
// classifier deciding which exercise is happening, because the tab the user
// picked already says so. That's what removes the "resting in plank position
// between pushups gets read as a plank" confusion.
//
// Common interface:
//   update(features, tMs) -> { rep: boolean, status: string }
//   reset()
//   displayValue()  -> string shown on the big stat card
//   plankElapsedMs  -> (plank only) elapsed ms, used by the metrics report
//
// The actual rep-counting maths still lives in src/counters.js (unchanged), so
// threshold tuning there affects both this page and the baseline page.

// ---------------- Pushups ----------------
// Counting is unchanged (PushupCounter). On top of it, every counted rep is
// scored for form (see pushupForm.js). A "rep window" opens when the arms leave
// lockout and closes when the counter registers the rep; the lowest elbow,
// worst body-line and worst knee angles seen inside that window are scored.
// Lockout is judged a moment AFTER the count (the counter fires the instant the
// elbow crosses 155°, before the arms have actually finished extending), so each
// rep is finalised once the elbow peaks, or after LOCKOUT_WINDOW_MS at the latest.
const WINDOW_START_ELBOW = 155; // elbow below this = a rep is in progress
const LOCKOUT_DROP = 8; // elbow falling this far below its peak = top phase is over
const LOCKOUT_WINDOW_MS = 700;

export class PushupTracker {
  constructor() {
    this.counter = new PushupCounter();
    this.formVersion = 0;
    this._resetForm();
  }

  _resetForm() {
    this.reps = [];
    this.win = null;
    this.pending = null;
    this.elbowAvg = new RollingAverage(3);
    this.bodyAvg = new RollingAverage(5);
    this.kneeAvg = new RollingAverage(5);
    this.formVersion += 1;
  }

  reset() {
    this.counter.reset();
    this._resetForm();
  }

  update(features, tMs) {
    const before = this.counter.count;
    this.counter.update(features ? features.elbowAngle : null);
    const repDone = this.counter.count > before;

    if (features) this._trackForm(features, repDone, tMs);
    else if (this.pending && tMs - this.pending.doneAt > LOCKOUT_WINDOW_MS) this._finalizePending();

    return {
      rep: repDone,
      status: features ? `stage: ${this.counter.stage}` : 'no pose',
    };
  }

  _trackForm(features, repDone, tMs) {
    const elbow = this.elbowAvg.push(features.elbowAngle);
    const body = this.bodyAvg.push(features.bodyLineAngle);
    const knee = this.kneeAvg.push(features.kneeAngle);

    // 1) A finished rep waiting on its lockout peak.
    if (this.pending) {
      if (elbow !== null) this.pending.maxElbow = Math.max(this.pending.maxElbow, elbow);
      const droppedFromTop = elbow !== null && elbow < this.pending.maxElbow - LOCKOUT_DROP;
      if (droppedFromTop || tMs - this.pending.doneAt > LOCKOUT_WINDOW_MS) this._finalizePending();
    }

    // 2) Open / update the current rep window.
    if (elbow !== null && !this.win && elbow < WINDOW_START_ELBOW) {
      this.win = { minElbow: Infinity, minBody: Infinity, minKnee: Infinity };
    }
    if (this.win) {
      if (elbow !== null) this.win.minElbow = Math.min(this.win.minElbow, elbow);
      if (body !== null) this.win.minBody = Math.min(this.win.minBody, body);
      if (knee !== null) this.win.minKnee = Math.min(this.win.minKnee, knee);
    }

    // 3) The counter just registered a rep: close the window, wait for lockout.
    if (repDone) {
      if (this.pending) this._finalizePending();
      const w = this.win;
      const fin = (v) => (Number.isFinite(v) ? v : null);
      const rep = { n: this.reps.length + 1, tMs, grade: null };
      this.reps.push(rep);
      this.pending = {
        rep,
        minElbow: w ? fin(w.minElbow) : null,
        minBodyLine: w ? fin(w.minBody) : null,
        minKnee: w ? fin(w.minKnee) : null,
        maxElbow: Math.max(elbow ?? 0, features.elbowAngle ?? 0) || null,
        doneAt: tMs,
      };
      this.win = null;
    }
  }

  _finalizePending() {
    const p = this.pending;
    if (!p) return;
    const raw = { minElbow: p.minElbow, minBodyLine: p.minBodyLine, minKnee: p.minKnee, maxElbow: p.maxElbow };
    Object.assign(p.rep, scoreRep(raw), { raw });
    this.pending = null;
    this.formVersion += 1;
  }

  /** Score any rep still waiting on its lockout (call when a session ends or a report is built). */
  flush() {
    this._finalizePending();
  }

  /** Summary + per-rep detail, for the on-screen table and the JSON report. */
  getFormReport() {
    this.flush();
    const counts = { perfect: 0, average: 0, bad: 0, unscored: 0 };
    const scores = [];
    for (const r of this.reps) {
      if (!r.grade) continue;
      counts[r.grade] += 1;
      if (r.score !== null) scores.push(r.score);
    }
    return {
      config: FORM_CONFIG,
      counts,
      averageScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
      reps: this.reps
        .filter((r) => r.grade)
        .map((r) => ({
          n: r.n,
          tMs: r.tMs,
          grade: r.grade,
          score: r.score,
          issue: r.issue,
          minElbow: r.raw.minElbow,
          minBodyLine: r.raw.minBodyLine,
          minKnee: r.raw.minKnee,
          maxElbow: r.raw.maxElbow,
          metricScores: r.metricScores,
        })),
    };
  }

  displayValue() {
    return String(this.counter.count);
  }
}

// ---------------- Situps ----------------
export class SitupTracker {
  constructor() {
    this.counter = new SitupCounter();
  }
  reset() {
    this.counter.reset();
  }
  update(features) {
    const before = this.counter.count;
    this.counter.update(features ? features.hipAngle : null);
    return {
      rep: this.counter.count > before,
      status: features ? `stage: ${this.counter.stage}` : 'no pose',
    };
  }
  displayValue() {
    return String(this.counter.count);
  }
}

// ---------------- Plank ----------------
// With no classifier, the plank tab needs its own definition of "currently in
// a plank": body in a straight line, legs straight, and torso roughly
// horizontal. The horizontal check is what stops someone standing up straight
// from being timed as a plank. Thresholds are tunable; the debug panel on the
// Plank tab shows the live values they're compared against.
export const PLANK_BODY_LINE_MIN = 155; // shoulder-hip-ankle angle at/above this = straight body
export const PLANK_KNEE_MIN = 160; // knee angle at/above this = legs extended
export const PLANK_MAX_TORSO_TILT = 35; // torso may tilt at most this far from horizontal
export const PLANK_SUSTAIN_FRAMES = 8; // frames in a row that must pass before the timer starts
const SMOOTHING_WINDOW = 5;

export class PlankTracker {
  constructor() {
    this.timer = new PlankTimer();
    this.bodyAvg = new RollingAverage(SMOOTHING_WINDOW);
    this.kneeAvg = new RollingAverage(SMOOTHING_WINDOW);
    this.tiltAvg = new RollingAverage(SMOOTHING_WINDOW);
    this.streak = 0;
  }
  reset() {
    this.timer.reset();
    this.bodyAvg.reset();
    this.kneeAvg.reset();
    this.tiltAvg.reset();
    this.streak = 0;
  }
  get plankElapsedMs() {
    return this.timer.elapsedMs;
  }
  update(features, tMs) {
    if (!features) {
      this.streak = 0;
      this.timer.update(false, tMs);
      return { rep: false, status: this.timer.running ? 'paused (no pose)' : 'no pose' };
    }

    const body = this.bodyAvg.push(features.bodyLineAngle);
    const knee = this.kneeAvg.push(features.kneeAngle);
    const tilt = this.tiltAvg.push(features.torsoTiltDeg);

    const bodyOk = body !== null && body >= PLANK_BODY_LINE_MIN;
    const kneeOk = knee === null || knee >= PLANK_KNEE_MIN; // unknown knees don't block
    const tiltOk = tilt !== null && tilt <= PLANK_MAX_TORSO_TILT;

    this.streak = bodyOk && kneeOk && tiltOk ? this.streak + 1 : 0;
    const holding = this.streak >= PLANK_SUSTAIN_FRAMES;
    this.timer.update(holding, tMs);

    let status;
    if (holding) status = 'holding plank';
    else if (this.timer.running) status = 'paused (brief dropout)';
    else status = 'not in plank position';
    return { rep: false, status };
  }
  displayValue() {
    return (this.timer.elapsedMs / 1000).toFixed(1) + 's';
  }
}
