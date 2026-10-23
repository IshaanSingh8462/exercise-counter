// Shared between the live page and the replay page so both produce
// IDENTICAL report formatting/metrics logic — important for a fair
// before/after or live-vs-replay comparison: any difference in the numbers
// should come from the algorithm or the footage, never from the reporting
// code measuring things two different ways.

const META_FIELD_IDS = [
  'metaExercise',
  'metaPerson',
  'metaAngle',
  'metaDistance',
  'metaLighting',
  'metaPace',
  'metaBackground',
  'metaClothing',
  'metaOcclusion',
  'metaRepCount',
  'metaNotes',
];

/**
 * Reads the test-condition metadata form (same field IDs on both pages) and
 * returns a plain object. Any extra fields (e.g. { sourceType: 'replay',
 * fileName: '...' }) get merged in on top.
 */
export function collectMeta(extra = {}) {
  const meta = {};
  for (const id of META_FIELD_IDS) {
    const el = document.getElementById(id);
    if (el && el.value) meta[id.replace('meta', '').toLowerCase()] = el.value;
  }
  return { ...meta, ...extra };
}

function fmtNum(n, digits = 2, suffix = '') {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  return n.toFixed(digits) + suffix;
}

export function formatReportText(r) {
  const lines = [];
  lines.push(`Report generated: ${r.generatedAt}`);

  if (r.meta && Object.keys(r.meta).length > 0) {
    lines.push('');
    lines.push('--- Test condition ---');
    for (const [key, value] of Object.entries(r.meta)) {
      if (value) lines.push(`${key}: ${value}`);
    }
  }

  lines.push('');
  lines.push('--- Startup timing ---');
  lines.push(`Model load time: ${fmtNum(r.startup.modelLoadMs, 0, ' ms')}`);
  lines.push(`Camera/video ready (after model): ${fmtNum(r.startup.cameraReadyMs, 0, ' ms')}`);
  lines.push(`Total startup time (click -> ready): ${fmtNum(r.startup.totalStartupMs, 0, ' ms')}`);
  lines.push(`Time to first detected pose: ${fmtNum(r.startup.timeToFirstPoseMs, 0, ' ms')}`);

  lines.push('');
  lines.push('--- Inference time (pose model, per frame) ---');
  if (r.inference) {
    lines.push(`Average: ${fmtNum(r.inference.avgMs, 2, ' ms')}`);
    lines.push(`Min: ${fmtNum(r.inference.minMs, 2, ' ms')}`);
    lines.push(`Max: ${fmtNum(r.inference.maxMs, 2, ' ms')}`);
    lines.push(`Samples: ${r.inference.samples}`);
  } else {
    lines.push('No samples yet.');
  }

  lines.push('');
  lines.push('--- Main-thread load (CPU usage proxy — NOT system-wide CPU%) ---');
  if (r.cpuLoadProxy) {
    lines.push(`Current: ${fmtNum(r.cpuLoadProxy.currentPct, 1, ' %')}`);
    lines.push(`Average: ${fmtNum(r.cpuLoadProxy.avgPct, 1, ' %')}`);
    lines.push(`Peak: ${fmtNum(r.cpuLoadProxy.peakPct, 1, ' %')}`);
  } else {
    lines.push('Not enough data yet (need >=1s of running).');
  }

  lines.push('');
  lines.push('--- Memory (Chrome JS heap only — NOT total process RAM) ---');
  if (r.memory) {
    lines.push(`Current: ${fmtNum(r.memory.currentMB, 1, ' MB')}`);
    lines.push(`Peak: ${fmtNum(r.memory.peakMB, 1, ' MB')}`);
    lines.push(`Browser heap limit: ${fmtNum(r.memory.limitMB, 1, ' MB')}`);
  } else {
    lines.push('performance.memory not available in this browser (Chrome/Edge only).');
  }

  ['pushup', 'situp'].forEach((ex) => {
    const m = r[ex];
    lines.push('');
    lines.push(`--- ${ex.charAt(0).toUpperCase() + ex.slice(1)} accuracy (needs "Mark true rep" taps) ---`);
    lines.push(`Ground-truth reps marked: ${m.groundTruthCount}`);
    lines.push(`System-detected reps: ${m.systemCount}`);
    lines.push(
      `True positives: ${m.truePositives}  False positives: ${m.falsePositives}  False negatives: ${m.falseNegatives}`
    );
    lines.push(`Precision: ${fmtNum(m.precision, 3)}  Recall: ${fmtNum(m.recall, 3)}  F1: ${fmtNum(m.f1, 3)}`);
    lines.push(`Accuracy (TP/(TP+FP+FN)): ${fmtNum(m.accuracy, 3)}`);
    lines.push(`Avg detection latency: ${fmtNum(m.avgDetectionLatencyMs, 0, ' ms')}`);
  });

  lines.push('');
  lines.push('--- Plank duration accuracy (needs ground-truth start/stop) ---');
  if (r.plank) {
    lines.push(`True duration: ${fmtNum(r.plank.trueMs / 1000, 1, ' s')}`);
    lines.push(`System duration: ${fmtNum(r.plank.systemMs / 1000, 1, ' s')}`);
    lines.push(`Error: ${fmtNum(r.plank.errorMs / 1000, 1, ' s')} (${fmtNum(r.plank.errorPct, 1, ' %')})`);
  } else {
    lines.push('No ground-truth plank timing recorded yet.');
  }

  return lines.join('\n');
}

/**
 * Renders a report into the given <pre> element and stashes the JSON for
 * download. Returns the report object.
 */
export function renderReportInto(reportOutputEl, metrics, plankElapsedMs, meta, nowTimestamp) {
  const r = metrics.buildReport(plankElapsedMs, meta, nowTimestamp);
  reportOutputEl.textContent = formatReportText(r);
  reportOutputEl.dataset.json = JSON.stringify(r, null, 2);
  reportOutputEl.hidden = false;
  return r;
}

export function downloadReportJSON(reportOutputEl, filenamePrefix = 'exercise-counter-metrics') {
  const json = reportOutputEl.dataset.json;
  if (!json) return;
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenamePrefix}-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
