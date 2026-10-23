// Instrumentation for running experiments on the counter. Two categories:
//
// 1. Things we can measure automatically and precisely (inference timing,
//    memory, startup/first-pose timing) — always wall-clock (performance.now()),
//    since these measure real compute performance regardless of video source.
//
// 2. Things that require GROUND TRUTH — accuracy/precision/recall/F1 for rep
//    counting are meaningless without knowing how many reps you *actually*
//    did and when. There's no way for the app to know this on its own, so
//    it exposes markGroundTruthRep()/markSystemRep() — call the former the
//    instant a real rep happens, and the app calls the latter automatically
//    whenever a counter increments. Matching the two event streams within a
//    tolerance window gives TP/FP/FN.
//
//    These accept an explicit `timestamp` (ms). In LIVE mode, omit it and it
//    defaults to performance.now(). In REPLAY mode, pass the video's own
//    currentTime * 1000 instead — this makes ground truth and system events
//    line up on the video's own timeline, so marking ground truth doesn't
//    have to happen in real time / at 1x speed / without pausing. It also
//    makes a replay run reproducible: the same video processed twice lands
//    system-rep timestamps at the same video positions both times.
//
// A note on CPU/RAM: browsers do not expose true OS-level CPU% or process
// RAM to JavaScript. What's reported here are the closest honest proxies:
//   - "main-thread load" = % of wall-clock time spent doing pose inference +
//     per-frame processing, sampled over rolling 1s windows. This reflects
//     how busy the tab's main thread is, not system-wide CPU usage.
//   - "memory" = performance.memory.usedJSHeapSize (Chrome/Chromium only) —
//     this is the JS heap, not total process RAM (which also includes the
//     WASM/GPU buffers MediaPipe allocates outside the JS heap).

export class MetricsTracker {
  constructor() {
    this.startupEvents = {};

    this.inferenceTimes = [];
    this.maxInferenceSamples = 2000;

    this.cpuWindow = { start: performance.now(), busyMs: 0 };
    this.cpuLoadSamples = [];

    this.memorySamples = [];

    this.groundTruth = { pushup: [], situp: [] };
    this.systemEvents = { pushup: [], situp: [] };

    // startTs/totalMs here are in whatever timeline is passed in (wall-clock
    // ms for live, video-time ms for replay) — just needs to be consistent
    // with the timestamps passed to update()/markGroundTruthRep/markSystemRep
    // for a given session.
    this.plankGroundTruth = { startTs: null, totalMs: 0 };
  }

  // ---- Startup / latency-to-first-pose (always wall-clock) ----

  recordEvent(name) {
    this.startupEvents[name] = performance.now();
  }

  getStartupMetrics() {
    const e = this.startupEvents;
    const from = (a, b) => (e[a] != null && e[b] != null ? e[b] - e[a] : null);
    return {
      modelLoadMs: from('startClicked', 'modelLoaded'),
      cameraReadyMs: from('modelLoaded', 'cameraReady'),
      totalStartupMs: from('startClicked', 'cameraReady'),
      timeToFirstPoseMs: from('startClicked', 'firstPoseDetected'),
    };
  }

  // ---- Inference timing (always wall-clock — measures real compute cost) ----

  recordInference(durationMs) {
    this.inferenceTimes.push(durationMs);
    if (this.inferenceTimes.length > this.maxInferenceSamples) this.inferenceTimes.shift();
  }

  getInferenceStats() {
    if (this.inferenceTimes.length === 0) return null;
    const sum = this.inferenceTimes.reduce((a, b) => a + b, 0);
    return {
      avgMs: sum / this.inferenceTimes.length,
      minMs: Math.min(...this.inferenceTimes),
      maxMs: Math.max(...this.inferenceTimes),
      samples: this.inferenceTimes.length,
    };
  }

  // ---- CPU load proxy (main-thread busy % per rolling 1s wall-clock window) ----

  recordFrameBusyTime(ms, now) {
    this.cpuWindow.busyMs += ms;
    const elapsed = now - this.cpuWindow.start;
    if (elapsed >= 1000) {
      const loadPct = (this.cpuWindow.busyMs / elapsed) * 100;
      this.cpuLoadSamples.push(loadPct);
      if (this.cpuLoadSamples.length > 120) this.cpuLoadSamples.shift();
      this.cpuWindow = { start: now, busyMs: 0 };
    }
  }

  getCpuLoadProxy() {
    if (this.cpuLoadSamples.length === 0) return null;
    const s = this.cpuLoadSamples;
    return {
      currentPct: s[s.length - 1],
      avgPct: s.reduce((a, b) => a + b, 0) / s.length,
      peakPct: Math.max(...s),
    };
  }

  // ---- Memory (Chrome-only heap sampling) ----

  sampleMemory() {
    if (typeof performance !== 'undefined' && performance.memory) {
      this.memorySamples.push(performance.memory.usedJSHeapSize);
      if (this.memorySamples.length > 600) this.memorySamples.shift();
    }
  }

  getMemoryStats() {
    if (typeof performance === 'undefined' || !performance.memory) return null;
    if (this.memorySamples.length === 0) return null;
    const toMB = (b) => b / (1024 * 1024);
    return {
      currentMB: toMB(this.memorySamples[this.memorySamples.length - 1]),
      peakMB: toMB(Math.max(...this.memorySamples)),
      limitMB: toMB(performance.memory.jsHeapSizeLimit),
      supported: true,
    };
  }

  // ---- Rep accuracy (ground truth vs system-detected events) ----

  markGroundTruthRep(exercise, timestamp = performance.now()) {
    if (!this.groundTruth[exercise]) return;
    this.groundTruth[exercise].push(timestamp);
  }

  markSystemRep(exercise, timestamp = performance.now()) {
    if (!this.systemEvents[exercise]) return;
    this.systemEvents[exercise].push(timestamp);
  }

  /**
   * Greedy nearest-neighbor matching between ground-truth and system-detected
   * rep timestamps within toleranceMs. Standard approach for scoring
   * event-detection systems (activity recognition, keyword spotting, etc.)
   * when there's no meaningful "true negative" to count.
   */
  computeRepMetrics(exercise, toleranceMs = 2500) {
    const truth = this.groundTruth[exercise] || [];
    const system = this.systemEvents[exercise] || [];
    const matchedTruth = new Set();
    const matchedSystem = new Set();
    const latencies = [];

    for (let i = 0; i < system.length; i++) {
      let bestJ = -1;
      let bestDist = Infinity;
      for (let j = 0; j < truth.length; j++) {
        if (matchedTruth.has(j)) continue;
        const dist = Math.abs(system[i] - truth[j]);
        if (dist <= toleranceMs && dist < bestDist) {
          bestDist = dist;
          bestJ = j;
        }
      }
      if (bestJ !== -1) {
        matchedTruth.add(bestJ);
        matchedSystem.add(i);
        latencies.push(system[i] - truth[bestJ]);
      }
    }

    const tp = matchedSystem.size;
    const fp = system.length - tp;
    const fn = truth.length - matchedTruth.size;
    const precision = tp + fp > 0 ? tp / (tp + fp) : null;
    const recall = tp + fn > 0 ? tp / (tp + fn) : null;
    const f1 =
      precision !== null && recall !== null && precision + recall > 0
        ? (2 * (precision * recall)) / (precision + recall)
        : null;
    // No true negatives exist for event detection, so "accuracy" here is
    // TP / (TP + FP + FN) — equivalent to the Jaccard index of the two event sets.
    const accuracy = tp + fp + fn > 0 ? tp / (tp + fp + fn) : null;
    const avgLatencyMs =
      latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : null;

    return {
      groundTruthCount: truth.length,
      systemCount: system.length,
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      precision,
      recall,
      f1,
      accuracy,
      avgDetectionLatencyMs: avgLatencyMs,
    };
  }

  // ---- Plank ground truth (single duration comparison, not event-based) ----

  startPlankGroundTruth(timestamp = performance.now()) {
    this.plankGroundTruth.startTs = timestamp;
  }

  stopPlankGroundTruth(timestamp = performance.now()) {
    if (this.plankGroundTruth.startTs !== null) {
      this.plankGroundTruth.totalMs += timestamp - this.plankGroundTruth.startTs;
      this.plankGroundTruth.startTs = null;
    }
  }

  isPlankGroundTruthRunning() {
    return this.plankGroundTruth.startTs !== null;
  }

  getPlankAccuracy(systemElapsedMs, nowTimestamp = performance.now()) {
    const liveExtra =
      this.plankGroundTruth.startTs !== null ? nowTimestamp - this.plankGroundTruth.startTs : 0;
    const trueMs = this.plankGroundTruth.totalMs + liveExtra;
    if (trueMs === 0) return null;
    const errorMs = systemElapsedMs - trueMs;
    return {
      trueMs,
      systemMs: systemElapsedMs,
      errorMs,
      errorPct: (errorMs / trueMs) * 100,
    };
  }

  // ---- Reset / export ----

  resetExperimentData() {
    // Keeps startup timestamps (those are one-shot, session-level facts);
    // clears everything that accumulates during a workout so you can run
    // a fresh experiment without restarting the app.
    this.inferenceTimes = [];
    this.cpuLoadSamples = [];
    this.memorySamples = [];
    this.groundTruth = { pushup: [], situp: [] };
    this.systemEvents = { pushup: [], situp: [] };
    this.plankGroundTruth = { startTs: null, totalMs: 0 };
  }

  /**
   * Replay-mode-specific: clears only what a fresh detection pass would
   * regenerate (system-detected reps, inference/CPU/memory samples), while
   * KEEPING ground truth marks intact. This is what makes "mark ground
   * truth once, re-run detection after a code change, compare" possible —
   * you don't want to have to re-mark ground truth every time you re-test
   * the same recording against an updated algorithm.
   */
  resetSystemDetections() {
    this.inferenceTimes = [];
    this.cpuLoadSamples = [];
    this.memorySamples = [];
    this.systemEvents = { pushup: [], situp: [] };
  }

  buildReport(plankSystemElapsedMs, meta = {}, plankNowTimestamp = performance.now()) {
    return {
      generatedAt: new Date().toISOString(),
      meta,
      startup: this.getStartupMetrics(),
      inference: this.getInferenceStats(),
      cpuLoadProxy: this.getCpuLoadProxy(),
      memory: this.getMemoryStats(),
      pushup: this.computeRepMetrics('pushup'),
      situp: this.computeRepMetrics('situp'),
      plank: this.getPlankAccuracy(plankSystemElapsedMs, plankNowTimestamp),
    };
  }
}
