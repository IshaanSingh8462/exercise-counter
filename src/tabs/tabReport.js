// Per-tab reporting. Same metrics and same JSON field names as the baseline
// report (src/report.js), but each report only contains the ONE exercise the
// tab is about, plus a "tab" field and meta.algorithm = 'tabs-v1' so reports
// from this page are easy to tell apart from baseline-v0 reports.

export const ALGORITHM_TAG = 'tabs-v1';

// data-meta="person" etc. in the panel template -> key used in the JSON.
// Keys match what the baseline's collectMeta() produces (e.g. 'repcount').
const META_FIELDS = [
  ['person', 'person'],
  ['angle', 'angle'],
  ['distance', 'distance'],
  ['lighting', 'lighting'],
  ['pace', 'pace'],
  ['background', 'background'],
  ['clothing', 'clothing'],
  ['occlusion', 'occlusion'],
  ['repcount', 'repcount'],
  ['notes', 'notes'],
];

export function collectPanelMeta(root, extra = {}) {
  const meta = {};
  for (const [attr, key] of META_FIELDS) {
    const el = root.querySelector(`[data-meta="${attr}"]`);
    if (el && el.value) meta[key] = el.value;
  }
  return { ...meta, ...extra };
}

export function buildTabReport(def, metrics, plankElapsedMs, meta, nowTs, startup, form) {
  const full = metrics.buildReport(plankElapsedMs ?? 0, meta, nowTs);
  const out = {
    generatedAt: full.generatedAt,
    tab: def.id,
    meta,
    startup,
    inference: full.inference,
    cpuLoadProxy: full.cpuLoadProxy,
    memory: full.memory,
  };
  if (def.repKey) out[def.repKey] = full[def.repKey];
  else out.plank = full.plank;
  if (form) out.form = form;
  return out;
}

function fmt(n, digits = 2, suffix = '') {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  return n.toFixed(digits) + suffix;
}

export function formatTabReport(r, def) {
  const L = [];
  L.push(`Report generated: ${r.generatedAt}`);
  L.push(`Tab: ${def.tabLabel}`);

  if (r.meta && Object.keys(r.meta).length > 0) {
    L.push('', '--- Test condition ---');
    for (const [k, v] of Object.entries(r.meta)) if (v) L.push(`${k}: ${v}`);
  }

  L.push('', '--- Startup timing ---');
  L.push(`Model load time (one-time, shared by all tabs): ${fmt(r.startup.modelLoadMs, 0, ' ms')}`);
  L.push(`Camera/video ready (after model): ${fmt(r.startup.sourceReadyMs, 0, ' ms')}`);
  L.push(`Time to first detected pose (from start click): ${fmt(r.startup.timeToFirstPoseMs, 0, ' ms')}`);

  L.push('', '--- Inference time (pose model, per frame) ---');
  if (r.inference) {
    L.push(`Average: ${fmt(r.inference.avgMs, 2, ' ms')}`);
    L.push(`Min: ${fmt(r.inference.minMs, 2, ' ms')}`);
    L.push(`Max: ${fmt(r.inference.maxMs, 2, ' ms')}`);
    L.push(`Samples: ${r.inference.samples}`);
  } else {
    L.push('No samples yet.');
  }

  L.push('', '--- Main-thread load (CPU usage proxy — NOT system-wide CPU%) ---');
  if (r.cpuLoadProxy) {
    L.push(`Current: ${fmt(r.cpuLoadProxy.currentPct, 1, ' %')}`);
    L.push(`Average: ${fmt(r.cpuLoadProxy.avgPct, 1, ' %')}`);
    L.push(`Peak: ${fmt(r.cpuLoadProxy.peakPct, 1, ' %')}`);
  } else {
    L.push('Not enough data yet (need >=1s of running).');
  }

  L.push('', '--- Memory (Chrome JS heap only — NOT total process RAM) ---');
  if (r.memory) {
    L.push(`Current: ${fmt(r.memory.currentMB, 1, ' MB')}`);
    L.push(`Peak: ${fmt(r.memory.peakMB, 1, ' MB')}`);
  } else {
    L.push('performance.memory not available in this browser (Chrome/Edge only).');
  }

  if (def.repKey) {
    const m = r[def.repKey];
    L.push('', `--- ${def.exerciseName} accuracy (needs "Mark true rep" taps) ---`);
    L.push(`Ground-truth reps marked: ${m.groundTruthCount}`);
    L.push(`System-detected reps: ${m.systemCount}`);
    L.push(`True positives: ${m.truePositives}  False positives: ${m.falsePositives}  False negatives: ${m.falseNegatives}`);
    L.push(`Precision: ${fmt(m.precision, 3)}  Recall: ${fmt(m.recall, 3)}  F1: ${fmt(m.f1, 3)}`);
    L.push(`Accuracy (TP/(TP+FP+FN)): ${fmt(m.accuracy, 3)}`);
    L.push(`Avg detection latency: ${fmt(m.avgDetectionLatencyMs, 0, ' ms')}`);
    if (r.form) {
      const f = r.form;
      L.push('', '--- Pushup form quality ---');
      L.push(`Perfect: ${f.counts.perfect}  Average: ${f.counts.average}  Bad: ${f.counts.bad}` + (f.counts.unscored ? `  Unscored: ${f.counts.unscored}` : ''));
      L.push(`Average rep score: ${fmt(f.averageScore, 1)} / 100`);
      for (const x of f.reps) {
        L.push(
          `  Rep ${x.n}: ${x.grade} (${fmt(x.score, 0)}) — depth ${fmt(x.minElbow, 0, '°')}, body ${fmt(x.minBodyLine, 0, '°')}, ` +
            `legs ${fmt(x.minKnee, 0, '°')}, lockout ${fmt(x.maxElbow, 0, '°')} — ${x.issue}`
        );
      }
    }
  } else {
    L.push('', '--- Plank duration accuracy (needs ground-truth start/stop) ---');
    if (r.plank) {
      L.push(`True duration: ${fmt(r.plank.trueMs / 1000, 1, ' s')}`);
      L.push(`System duration: ${fmt(r.plank.systemMs / 1000, 1, ' s')}`);
      L.push(`Error: ${fmt(r.plank.errorMs / 1000, 1, ' s')} (${fmt(r.plank.errorPct, 1, ' %')})`);
    } else {
      L.push('No ground-truth plank timing recorded yet.');
    }
  }
  return L.join('\n');
}

export function downloadJSON(jsonString, filenamePrefix) {
  if (!jsonString) return;
  const blob = new Blob([jsonString], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenamePrefix}-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
