import { FilesetResolver, PoseLandmarker, DrawingUtils } from '@mediapipe/tasks-vision';
import { extractFeatures } from './pose.js';
import { ExerciseClassifier } from './classifier.js';
import { PushupCounter, SitupCounter, PlankTimer } from './counters.js';
import { MetricsTracker } from './metrics.js';
import { collectMeta, renderReportInto, downloadReportJSON } from './report.js';

const video = document.getElementById('webcam');
const canvas = document.getElementById('overlay');
const ctx = canvas.getContext('2d');
const modeBadge = document.getElementById('modeBadge');
const startBtn = document.getElementById('startBtn');
const resetBtn = document.getElementById('resetBtn');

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
let running = false;
let lastVideoTime = -1;
let firstPoseRecorded = false;
let lastMemorySampleAt = 0;

async function createPoseLandmarker() {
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
}

async function startCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: 640, height: 480 },
    audio: false,
  });
  video.srcObject = stream;

  await new Promise((resolve) => {
    video.onloadedmetadata = () => resolve();
  });
  video.play();

  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  drawingUtils = new DrawingUtils(ctx);
}

function setActiveCard(mode) {
  pushupCard.classList.toggle('active', mode === 'pushup');
  situpCard.classList.toggle('active', mode === 'situp');
  plankCard.classList.toggle('active', mode === 'plank');
}

function formatTime(ms) {
  return (ms / 1000).toFixed(1) + 's';
}

function renderFrame() {
  if (!running) return;

  const frameStart = performance.now();
  const now = frameStart;

  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;

    const inferenceStart = performance.now();
    const result = poseLandmarker.detectForVideo(video, now);
    const inferenceMs = performance.now() - inferenceStart;
    metrics.recordInference(inferenceMs);

    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    let mode = classifier.currentMode;

    const hasPose = result.landmarks && result.landmarks.length > 0;

    if (hasPose) {
      if (!firstPoseRecorded) {
        metrics.recordEvent('firstPoseDetected');
        firstPoseRecorded = true;
      }

      // Draw using image-space landmarks (pixel-mappable for the canvas overlay).
      const imageLandmarks = result.landmarks[0];
      drawingUtils.drawLandmarks(imageLandmarks, { radius: 3 });
      drawingUtils.drawConnectors(imageLandmarks, PoseLandmarker.POSE_CONNECTIONS);

      // Classify/count using WORLD landmarks (metric 3D) — far less sensitive
      // to camera angle/foreshortening than the 2D image landmarks.
      const worldLandmarks = result.worldLandmarks && result.worldLandmarks[0];
      const features = extractFeatures(worldLandmarks);
      mode = classifier.update(features);

      if (features) {
        debugElbow.textContent = features.elbowAngle ? features.elbowAngle.toFixed(0) + '°' : '–';
        debugHip.textContent = features.hipAngle ? features.hipAngle.toFixed(0) + '°' : '–';
        debugKnee.textContent = features.kneeAngle ? features.kneeAngle.toFixed(0) + '°' : '–';
        debugBodyLine.textContent = features.bodyLineAngle
          ? features.bodyLineAngle.toFixed(0) + '°'
          : '–';
      }

      if (mode === 'pushup') {
        const before = pushupCounter.count;
        pushupCounter.update(features ? features.elbowAngle : null);
        if (pushupCounter.count > before) metrics.markSystemRep('pushup');
      } else if (mode === 'situp') {
        const before = situpCounter.count;
        situpCounter.update(features ? features.hipAngle : null);
        if (situpCounter.count > before) metrics.markSystemRep('situp');
      }
      plankTimer.update(mode === 'plank', now);
    } else {
      plankTimer.update(false, now);
    }

    ctx.restore();

    modeBadge.textContent = mode === 'none' ? 'Detecting…' : mode;
    debugMode.textContent = mode;
    setActiveCard(mode);

    pushupCountEl.textContent = pushupCounter.count;
    situpCountEl.textContent = situpCounter.count;
    plankTimeEl.textContent = formatTime(plankTimer.elapsedMs);
  }

  const frameMs = performance.now() - frameStart;
  metrics.recordFrameBusyTime(frameMs, now);

  if (now - lastMemorySampleAt > 1000) {
    metrics.sampleMemory();
    lastMemorySampleAt = now;
  }

  requestAnimationFrame(renderFrame);
}

async function start() {
  startBtn.disabled = true;
  startBtn.textContent = 'Loading…';
  metrics.recordEvent('startClicked');
  try {
    await createPoseLandmarker();
    metrics.recordEvent('modelLoaded');
    await startCamera();
    metrics.recordEvent('cameraReady');
    running = true;
    modeBadge.textContent = 'Detecting…';
    startBtn.textContent = 'Running';
    requestAnimationFrame(renderFrame);
  } catch (err) {
    console.error(err);
    modeBadge.textContent = 'Camera/model error — see console';
    startBtn.disabled = false;
    startBtn.textContent = 'Start Camera';
  }
}

function resetCounts() {
  pushupCounter.reset();
  situpCounter.reset();
  plankTimer.reset();
  classifier.reset();
  pushupCountEl.textContent = '0';
  situpCountEl.textContent = '0';
  plankTimeEl.textContent = '0.0s';
}

startBtn.addEventListener('click', start);
resetBtn.addEventListener('click', resetCounts);

markPushupBtn.addEventListener('click', () => metrics.markGroundTruthRep('pushup'));
markSitupBtn.addEventListener('click', () => metrics.markGroundTruthRep('situp'));

plankGtBtn.addEventListener('click', () => {
  if (metrics.isPlankGroundTruthRunning()) {
    metrics.stopPlankGroundTruth();
    plankGtBtn.textContent = 'Start True Plank Timer';
    plankGtBtn.classList.remove('active-timer');
  } else {
    metrics.startPlankGroundTruth();
    plankGtBtn.textContent = 'Stop True Plank Timer';
    plankGtBtn.classList.add('active-timer');
  }
});

reportBtn.addEventListener('click', () => {
  const meta = collectMeta({ sourceType: 'live' });
  renderReportInto(reportOutput, metrics, plankTimer.elapsedMs, meta);
});

downloadReportBtn.addEventListener('click', () => {
  if (reportOutput.hidden) {
    const meta = collectMeta({ sourceType: 'live' });
    renderReportInto(reportOutput, metrics, plankTimer.elapsedMs, meta);
  }
  downloadReportJSON(reportOutput, 'exercise-counter-live');
});

resetMetricsBtn.addEventListener('click', () => {
  metrics.resetExperimentData();
  reportOutput.hidden = true;
  reportOutput.textContent = '';
});
