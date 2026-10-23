import { FilesetResolver, PoseLandmarker, DrawingUtils } from '@mediapipe/tasks-vision';
import { extractFeatures } from './pose.js';
import { ExerciseClassifier } from './classifier.js';
import { PushupCounter, SitupCounter, PlankTimer } from './counters.js';
import { MetricsTracker } from './metrics.js';
import { collectMeta, renderReportInto, downloadReportJSON } from './report.js';

const video = document.getElementById('replayVideo');
const canvas = document.getElementById('overlay');
const ctx = canvas.getContext('2d');
const modeBadge = document.getElementById('modeBadge');

const fileInput = document.getElementById('videoFile');
const fileLabelText = document.getElementById('fileLabelText');
const loadModelBtn = document.getElementById('loadModelBtn');
const runDetectionBtn = document.getElementById('runDetectionBtn');
const playbackRateSelect = document.getElementById('playbackRate');
const passStatus = document.getElementById('passStatus');

const pushupCountEl = document.getElementById('pushupCount');
const situpCountEl = document.getElementById('situpCount');
const plankTimeEl = document.getElementById('plankTime');
const pushupCard = document.getElementById('pushupCard');
const situpCard = document.getElementById('situpCard');
const plankCard = document.getElementById('plankCard');

const debugMode = document.getElementById('debugMode');
const debugElbow = document.getElementById('debugElbow');
const debugHip = document.getElementById('debugHip');
const debugKnee = document.getElementById('debugKnee');
const debugBodyLine = document.getElementById('debugBodyLine');

const playPauseBtn = document.getElementById('playPauseBtn');
const stepBackBtn = document.getElementById('stepBackBtn');
const stepFwdBtn = document.getElementById('stepFwdBtn');
const timeReadout = document.getElementById('timeReadout');

const markPushupBtn = document.getElementById('markPushupBtn');
const markSitupBtn = document.getElementById('markSitupBtn');
const plankGtBtn = document.getElementById('plankGtBtn');
const reportBtn = document.getElementById('reportBtn');
const downloadReportBtn = document.getElementById('downloadReportBtn');
const resetMetricsBtn = document.getElementById('resetMetricsBtn');
const reportOutput = document.getElementById('reportOutput');

const classifier = new ExerciseClassifier();
const pushupCounter = new PushupCounter();
const situpCounter = new SitupCounter();
const plankTimer = new PlankTimer();
const metrics = new MetricsTracker();

let poseLandmarker = null;
let drawingUtils = null;
let modelLoaded = false;
let videoLoaded = false;
let objectUrl = null;

let passRunning = false;
let lastProcessedVideoTime = -1;

// --- Timestamp handling ---
// MediaPipe's detectForVideo() requires a strictly increasing timestamp for
// the lifetime of the PoseLandmarker instance. But re-running a detection
// pass means seeking the video back to 0, and ground-truth marking needs to
// seek/scrub freely — both of which would go "backwards" in time. So we use
// TWO separate timelines:
//   - landmarkerTs: strictly increasing, fed only to detectForVideo. Jumps
//     forward by a large offset at the start of each pass so it never
//     collides with a previous pass's values.
//   - videoPositionMs (video.currentTime * 1000): the video's own timeline,
//     used for everything WE care about (system rep events, ground truth
//     events, plank duration) — this is what makes ground truth and system
//     detections line up correctly across repeated passes and free scrubbing.
let landmarkerTsOffset = 0;
let lastLandmarkerTs = -1;

let lastMemorySampleAt = 0;
let firstPoseRecorded = false;

function setActiveCard(mode) {
  pushupCard.classList.toggle('active', mode === 'pushup');
  situpCard.classList.toggle('active', mode === 'situp');
  plankCard.classList.toggle('active', mode === 'plank');
}

function formatTime(ms) {
  return (ms / 1000).toFixed(1) + 's';
}

function updateReadyState() {
  runDetectionBtn.disabled = !(modelLoaded && videoLoaded) || passRunning;
}

async function loadModel() {
  loadModelBtn.disabled = true;
  loadModelBtn.textContent = 'Loading…';
  metrics.recordEvent('startClicked');
  try {
    const vision = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
    );
    poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
    metrics.recordEvent('modelLoaded');
    modelLoaded = true;
    loadModelBtn.textContent = 'Model Loaded';
    if (videoLoaded) metrics.recordEvent('cameraReady');
    updateReadyState();
  } catch (err) {
    console.error(err);
    loadModelBtn.textContent = 'Load Model (failed — see console)';
    loadModelBtn.disabled = false;
  }
}

function onFileSelected(e) {
  const file = e.target.files[0];
  if (!file) return;

  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(file);
  video.src = objectUrl;
  video.load();
  fileLabelText.textContent = file.name;
  videoLoaded = false;
  drawingUtils = null;

  video.onloadedmetadata = () => {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    drawingUtils = new DrawingUtils(ctx);
    videoLoaded = true;
    firstPoseRecorded = false;

    // New footage = a fresh experiment: clear counts, classifier state, and
    // ALL metrics including ground truth (old ground truth doesn't apply to
    // new footage).
    resetAll();

    if (modelLoaded) metrics.recordEvent('cameraReady');
    modeBadge.textContent = 'Ready — click Run Detection Pass';
    passStatus.textContent = 'not run';
    updateReadyState();
  };
}

function processFrame(videoPositionMs) {
  landmarkerTsOffset = Math.max(landmarkerTsOffset, lastLandmarkerTs + 1);
  const landmarkerTs = landmarkerTsOffset + videoPositionMs;

  const inferenceStart = performance.now();
  const result = poseLandmarker.detectForVideo(video, landmarkerTs);
  const inferenceMs = performance.now() - inferenceStart;
  metrics.recordInference(inferenceMs);
  lastLandmarkerTs = landmarkerTs;

  ctx.save();
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  let mode = classifier.currentMode;
  const hasPose = result.landmarks && result.landmarks.length > 0;

  if (hasPose) {
    if (!firstPoseRecorded) {
      metrics.recordEvent('firstPoseDetected');
      firstPoseRecorded = true;
    }

    const imageLandmarks = result.landmarks[0];
    drawingUtils.drawLandmarks(imageLandmarks, { radius: 3 });
    drawingUtils.drawConnectors(imageLandmarks, PoseLandmarker.POSE_CONNECTIONS);

    const worldLandmarks = result.worldLandmarks && result.worldLandmarks[0];
    const features = extractFeatures(worldLandmarks);
    mode = classifier.update(features);

    if (features) {
      debugElbow.textContent = features.elbowAngle ? features.elbowAngle.toFixed(0) + '°' : '–';
      debugHip.textContent = features.hipAngle ? features.hipAngle.toFixed(0) + '°' : '–';
      debugKnee.textContent = features.kneeAngle ? features.kneeAngle.toFixed(0) + '°' : '–';
      debugBodyLine.textContent = features.bodyLineAngle ? features.bodyLineAngle.toFixed(0) + '°' : '–';
    }

    if (mode === 'pushup') {
      const before = pushupCounter.count;
      pushupCounter.update(features ? features.elbowAngle : null);
      if (pushupCounter.count > before) metrics.markSystemRep('pushup', videoPositionMs);
    } else if (mode === 'situp') {
      const before = situpCounter.count;
      situpCounter.update(features ? features.hipAngle : null);
      if (situpCounter.count > before) metrics.markSystemRep('situp', videoPositionMs);
    }
    plankTimer.update(mode === 'plank', videoPositionMs);
  } else {
    plankTimer.update(false, videoPositionMs);
  }

  ctx.restore();

  modeBadge.textContent = mode === 'none' ? 'Detecting…' : mode;
  debugMode.textContent = mode;
  setActiveCard(mode);
  pushupCountEl.textContent = pushupCounter.count;
  situpCountEl.textContent = situpCounter.count;
  plankTimeEl.textContent = formatTime(plankTimer.elapsedMs);
}

function detectionLoop() {
  if (!passRunning) return;

  const frameStart = performance.now();

  if (video.currentTime !== lastProcessedVideoTime && !video.paused) {
    lastProcessedVideoTime = video.currentTime;
    processFrame(video.currentTime * 1000);
  }

  const frameMs = performance.now() - frameStart;
  metrics.recordFrameBusyTime(frameMs, frameStart);
  if (frameStart - lastMemorySampleAt > 1000) {
    metrics.sampleMemory();
    lastMemorySampleAt = frameStart;
  }

  if (video.ended) {
    finishDetectionPass();
    return;
  }

  requestAnimationFrame(detectionLoop);
}

function startDetectionPass() {
  if (!modelLoaded || !videoLoaded || passRunning) return;

  pushupCounter.reset();
  situpCounter.reset();
  plankTimer.reset();
  classifier.reset();
  metrics.resetSystemDetections(); // keeps ground truth marks intact

  lastProcessedVideoTime = -1;
  passRunning = true;
  video.controls = false;
  [playPauseBtn, stepBackBtn, stepFwdBtn].forEach((b) => (b.disabled = true));
  updateReadyState();

  passStatus.textContent = 'running…';
  runDetectionBtn.textContent = 'Running…';

  video.muted = true;
  video.playbackRate = parseFloat(playbackRateSelect.value) || 1;

  const beginPlayback = () => {
    video.play();
    requestAnimationFrame(detectionLoop);
  };

  // If we're already at position 0, setting currentTime = 0 is a no-op and
  // 'seeked' will never fire — in that case just start immediately. As a
  // safety net for any other browser quirk, fall back to starting anyway
  // after a short timeout even if 'seeked' doesn't fire.
  const alreadyAtStart = video.currentTime === 0;
  video.currentTime = 0;

  if (alreadyAtStart) {
    beginPlayback();
  } else {
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      video.removeEventListener('seeked', onSeeked);
      clearTimeout(fallbackTimer);
      beginPlayback();
    };
    const onSeeked = () => start();
    video.addEventListener('seeked', onSeeked);
    const fallbackTimer = setTimeout(start, 500);
  }
}

function finishDetectionPass() {
  passRunning = false;
  video.controls = true;
  [playPauseBtn, stepBackBtn, stepFwdBtn].forEach((b) => (b.disabled = false));
  runDetectionBtn.textContent = 'Run Detection Pass';
  passStatus.textContent = `complete — ${pushupCounter.count} pushups, ${situpCounter.count} situps, ${formatTime(
    plankTimer.elapsedMs
  )} plank`;
  updateReadyState();
}

function resetAll() {
  pushupCounter.reset();
  situpCounter.reset();
  plankTimer.reset();
  classifier.reset();
  metrics.resetExperimentData();
  pushupCountEl.textContent = '0';
  situpCountEl.textContent = '0';
  plankTimeEl.textContent = '0.0s';
  plankGtBtn.textContent = 'Start True Plank Timer';
  plankGtBtn.classList.remove('active-timer');
  reportOutput.hidden = true;
  reportOutput.textContent = '';
}

// --- Ground-truth / scrub controls (video's own timeline, independent of the detection pass) ---

function updateTimeReadout() {
  timeReadout.textContent = video.currentTime.toFixed(2) + 's';
  requestAnimationFrame(updateTimeReadout);
}
updateTimeReadout();

playPauseBtn.addEventListener('click', () => {
  if (video.paused) video.play();
  else video.pause();
});

const FRAME_STEP = 1 / 30; // approximate — good enough for ground-truth marking precision

stepBackBtn.addEventListener('click', () => {
  video.pause();
  video.currentTime = Math.max(0, video.currentTime - FRAME_STEP);
});

stepFwdBtn.addEventListener('click', () => {
  video.pause();
  video.currentTime = Math.min(video.duration || Infinity, video.currentTime + FRAME_STEP);
});

markPushupBtn.addEventListener('click', () => metrics.markGroundTruthRep('pushup', video.currentTime * 1000));
markSitupBtn.addEventListener('click', () => metrics.markGroundTruthRep('situp', video.currentTime * 1000));

plankGtBtn.addEventListener('click', () => {
  const t = video.currentTime * 1000;
  if (metrics.isPlankGroundTruthRunning()) {
    metrics.stopPlankGroundTruth(t);
    plankGtBtn.textContent = 'Start True Plank Timer';
    plankGtBtn.classList.remove('active-timer');
  } else {
    metrics.startPlankGroundTruth(t);
    plankGtBtn.textContent = 'Stop True Plank Timer';
    plankGtBtn.classList.add('active-timer');
  }
});

reportBtn.addEventListener('click', () => {
  const meta = collectMeta({ sourceType: 'replay', fileName: fileLabelText.textContent });
  renderReportInto(reportOutput, metrics, plankTimer.elapsedMs, meta, video.currentTime * 1000);
});

downloadReportBtn.addEventListener('click', () => {
  if (reportOutput.hidden) {
    const meta = collectMeta({ sourceType: 'replay', fileName: fileLabelText.textContent });
    renderReportInto(reportOutput, metrics, plankTimer.elapsedMs, meta, video.currentTime * 1000);
  }
  downloadReportJSON(reportOutput, 'exercise-counter-replay');
});

resetMetricsBtn.addEventListener('click', resetAll);

fileInput.addEventListener('change', onFileSelected);
loadModelBtn.addEventListener('click', loadModel);
runDetectionBtn.addEventListener('click', startDetectionPass);
