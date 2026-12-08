// Pushup form scoring. Pure functions + one config object, so you can tune the
// numbers here without touching any other file.
//
// Every pushup is still COUNTED (counting lives in src/counters.js and is
// unchanged). This file only decides how GOOD each counted rep was.
//
// For each rep we measure four things over the rep's own frames:
//   depth     lowest elbow angle reached          (lower  = deeper = better)
//   bodyLine  worst shoulder-hip-ankle angle      (180 = ruler-straight; hips sagging OR piking lowers it)
//   legs      worst knee angle                    (180 = straight legs; bent knees lowers it)
//   lockout   highest elbow angle at the top      (higher = arms fully locked out = better)
//
// Each measure becomes a 0-100 score by sliding linearly between two anchors:
//   value at/past `perfect` -> 100,  value at/past `zero` -> 0.
// The four scores are combined with the weights below into an overall 0-100
// rep score, then bucketed into Perfect / Average / Bad.
//
// NOTE: these numbers are a sensible starting point, not ground truth. Check
// them against your own footage (the per-rep table + JSON report show the raw
// angles) and adjust.

export const FORM_CONFIG = {
  metrics: {
    depth: { label: 'Depth (lowest elbow angle)', perfect: 85, zero: 110, weight: 0.35, issue: 'Not deep enough' },
    bodyLine: { label: 'Body line (worst hip angle)', perfect: 170, zero: 140, weight: 0.3, issue: 'Hips sagging or piking' },
    legs: { label: 'Legs (worst knee angle)', perfect: 170, zero: 140, weight: 0.2, issue: 'Knees bent / legs not straight' },
    lockout: { label: 'Lockout (top elbow angle)', perfect: 170, zero: 150, weight: 0.15, issue: 'Arms not fully locked out' },
  },
  perfectMinScore: 85, // overall score >= this  -> Perfect
  averageMinScore: 65, // overall score >= this  -> Average, otherwise Bad
  issueBelowScore: 80, // the weakest measure is named as the "issue" only if it scored under this
};

/** Slide value between anchors -> 0..100. Works whether perfect > zero or perfect < zero. */
export function scoreMetric(value, { perfect, zero }) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const t = (value - zero) / (perfect - zero);
  return Math.max(0, Math.min(1, t)) * 100;
}

/**
 * raw = { minElbow, minBodyLine, minKnee, maxElbow } (any may be null if that
 * joint wasn't visible during the rep). Returns the rep's score, grade, and
 * main issue. Metrics that couldn't be measured are skipped and the remaining
 * weights are rescaled, so a rep with hidden knees isn't punished for it.
 */
export function scoreRep(raw, config = FORM_CONFIG) {
  const values = {
    depth: raw.minElbow,
    bodyLine: raw.minBodyLine,
    legs: raw.minKnee,
    lockout: raw.maxElbow,
  };

  const metricScores = {};
  let weighted = 0;
  let weightSum = 0;
  let worstKey = null;
  let worstScore = Infinity;

  for (const [key, cfg] of Object.entries(config.metrics)) {
    const s = scoreMetric(values[key], cfg);
    metricScores[key] = s;
    if (s === null) continue;
    weighted += s * cfg.weight;
    weightSum += cfg.weight;
    if (s < worstScore) {
      worstScore = s;
      worstKey = key;
    }
  }

  if (weightSum === 0) {
    return { score: null, grade: 'unscored', issue: 'Could not measure this rep', metricScores, values };
  }

  const score = weighted / weightSum;
  const grade = score >= config.perfectMinScore ? 'perfect' : score >= config.averageMinScore ? 'average' : 'bad';
  // Only name an issue when the rep isn't Perfect. If nothing stands out on its own
  // (every measure scored fairly well) but the total still fell short, say so.
  let issue = 'Clean rep';
  if (grade !== 'perfect') {
    issue = worstScore < config.issueBelowScore ? config.metrics[worstKey].issue : 'Several small issues';
  }
  return { score, grade, issue, metricScores, values };
}
