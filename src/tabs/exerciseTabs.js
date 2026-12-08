import { PushupTracker, SitupTracker, PlankTracker } from './trackers.js';

// One entry per tab. To add a new exercise later (e.g. squats), add an entry
// here plus a tracker in trackers.js — nothing else needs to change.
//
// repKey: which MetricsTracker ground-truth stream the tab scores against
//         ('pushup' | 'situp'), or null for the plank tab (duration-based).
// debug:  which feature values to show live in the tab's debug panel.

export const EXERCISES = [
  {
    id: 'pushup',
    tabLabel: 'Pushups',
    exerciseName: 'Pushup',
    statLabel: 'Pushups',
    repKey: 'pushup',
    createTracker: () => new PushupTracker(),
    hasForm: true,
    blurb:
      'A rep counts when the elbow angle drops below 100° and then returns above 155° — every rep is counted. Each rep is then graded Perfect / Average / Bad from its depth, body line, legs and lockout. Resting in a plank between reps is fine. Film from the side.',
    gtMarkLabel: 'Mark True Pushup Rep',
    debug: [
      { key: 'elbowAngle', label: 'Elbow angle' },
      { key: 'bodyLineAngle', label: 'Body line angle' },
      { key: 'kneeAngle', label: 'Knee angle' },
      { key: 'torsoTiltDeg', label: 'Torso tilt from horizontal' },
    ],
  },
  {
    id: 'situp',
    tabLabel: 'Situps',
    exerciseName: 'Situp',
    statLabel: 'Situps',
    repKey: 'situp',
    createTracker: () => new SitupTracker(),
    blurb:
      'A rep counts each time the hip angle goes from lying back to crunched and back again. Thresholds adapt to your own range of motion, so the first couple of reps calibrate it. Film from the side.',
    gtMarkLabel: 'Mark True Situp Rep',
    debug: [
      { key: 'hipAngle', label: 'Hip angle' },
      { key: 'kneeAngle', label: 'Knee angle' },
      { key: 'torsoTiltDeg', label: 'Torso tilt from horizontal' },
    ],
  },
  {
    id: 'plank',
    tabLabel: 'Plank',
    exerciseName: 'Plank',
    statLabel: 'Plank Time',
    repKey: null,
    createTracker: () => new PlankTracker(),
    blurb:
      'The timer runs while the body is in a straight line, legs are straight, and the torso is roughly horizontal. Brief dropouts (up to 1.2 s) pause the timer instead of resetting it. Film from the side.',
    gtMarkLabel: null,
    debug: [
      { key: 'bodyLineAngle', label: 'Body line angle' },
      { key: 'kneeAngle', label: 'Knee angle' },
      { key: 'torsoTiltDeg', label: 'Torso tilt from horizontal' },
      { key: 'elbowAngle', label: 'Elbow angle' },
    ],
  },
];
