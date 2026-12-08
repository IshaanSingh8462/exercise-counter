import { DrawingUtils, PoseLandmarker } from '@mediapipe/tasks-vision';
import { MetricsTracker } from '../metrics.js';
import { extractTabFeatures } from './features.js';
import { ALGORITHM_TAG, buildTabReport, collectPanelMeta, downloadJSON, formatTabReport } from './tabReport.js';

const FRAME_STEP = 1 / 30; // approximate — fine for ground-truth marking precision

/**
 * One TabPanel = everything for one exercise: its own video source (webcam or
 * uploaded file), its own tracker, its own MetricsTracker (so ground truth and
 * reports never mix between exercises), and its own report.
 *
 * Only the visible tab ever runs detection. Switching tabs stops any running
 * camera/detection pass but keeps counts and ground-truth marks, so you can
 * jump between tabs without losing anything.
 */
export class TabPanel {
  constructor(def, engine, root) {
    this.def = def;
    this.engine = engine;
    this.root = root;

    this.tracker = def.createTracker();
    this.metrics = new MetricsTracker();

    this.source = 'webcam'; // 'webcam' | 'file'
    this.isActive = false;
    this.running = false; // webcam loop or detection pass in progress
    this.passRunning = false; // true only for a file detection pass
    this.camStream = null;
    this.fileLoaded = false;
    this.objectUrl = null;
    this.drawingUtils = null;

    this.lastVideoTime = -1;
    this.lastMemorySampleAt = 0;
    this.streamStartPerf = 0;
    this.events = {}; // startup timing events (wall-clock)

    this._cacheElements();
    this._renderStaticText();
    this._bind();
    this._applySource();
    this._renderStats('idle');
    this._updateButtons();
  }

  // ---------- setup ----------

  q(role) {
    return this.root.querySelector(`[data-role="${role}"]`);
  }

  _cacheElements() {
    const q = (r) => this.q(r);
    this.camVideo = q('camVideo');
    this.fileVideo = q('fileVideo');
    this.canvas = q('overlay');
    this.ctx = this.canvas.getContext('2d');
    this.videoWrap = q('videoWrap');
    this.badge = q('badge');
    this.statValue = q('statValue');
    this.statStatus = q('statStatus');

    this.srcWebcamBtn = q('srcWebcam');
    this.srcFileBtn = q('srcFile');
    this.webcamControls = q('webcamControls');
    this.fileControls = q('fileControls');
    this.startCamBtn = q('startCamBtn');
    this.stopCamBtn = q('stopCamBtn');
    this.fileInput = q('fileInput');
    this.fileLabel = q('fileLabel');
    this.runBtn = q('runBtn');
    this.rateSelect = q('rate');
    this.passStatus = q('passStatus');
    this.resetCountsBtn = q('resetCountsBtn');

    this.scrubControls = q('scrubControls');
    this.playPauseBtn = q('playPauseBtn');
    this.stepBackBtn = q('stepBackBtn');
    this.stepFwdBtn = q('stepFwdBtn');
    this.timeReadout = q('timeReadout');

    this.markBtn = q('markBtn');
    this.undoBtn = q('undoBtn');
    this.plankGtBtn = q('plankGtBtn');
    this.gtReadout = q('gtReadout');
    this.reportBtn = q('reportBtn');
    this.downloadBtn = q('downloadBtn');
    this.resetAllBtn = q('resetAllBtn');
    this.reportOutput = q('reportOutput');
    this.debugPanel = q('debug');

    this.formPanel = q('formPanel');
    this.tallyPerfect = q('tallyPerfect');
    this.tallyAverage = q('tallyAverage');
    this.tallyBad = q('tallyBad');
    this.avgScoreEl = q('avgScore');
    this.lastRepEl = q('lastRep');
    this.repRows = q('repRows');
    this.lastFormVersion = -1;
  }

  _renderStaticText() {
    const d = this.def;
    this.q('blurb').textContent = d.blurb;
    this.q('statLabel').textContent = d.statLabel;
    this.q('exerciseName').textContent = d.exerciseName;

    // Debug rows for just this exercise's features.
    this.debugEls = {};
    for (const { key, label } of d.debug) {
      const row = document.createElement('div');
      row.append(`${label}: `);
      const span = document.createElement('span');
      span.textContent = '–';
      row.append(span);
      this.debugPanel.append(row);
      this.debugEls[key] = span;
    }

    // Ground-truth controls differ: rep exercises tap a button, plank uses a timer.
    const isPlank = !d.repKey;
    this.markBtn.hidden = isPlank;
    this.undoBtn.hidden = isPlank;
    this.plankGtBtn.hidden = !isPlank;
    this.gtReadout.hidden = isPlank;
    if (!isPlank) this.markBtn.textContent = d.gtMarkLabel;
    this._updateGtReadout();
    this.formPanel.hidden = !d.hasForm;
  }

  _bind() {
    this.srcWebcamBtn.addEventListener('click', () => this.setSource('webcam'));
    this.srcFileBtn.addEventListener('click', () => this.setSource('file'));

    this.startCamBtn.addEventListener('click', () => this.startCamera());
    this.stopCamBtn.addEventListener('click', () => this.stopCamera());

    this.fileInput.addEventListener('change', (e) => this._onFileSelected(e));
    this.runBtn.addEventListener('click', () => this.startDetectionPass());

    this.resetCountsBtn.addEventListener('click', () => this.resetCounts());
    this.resetAllBtn.addEventListener('click', () => this.resetAll());

    // Scrub controls (file source only)
    this.playPauseBtn.addEventListener('click', () => {
      const v = this.fileVideo;
      if (v.paused) v.play();
      else v.pause();
    });
    this.stepBackBtn.addEventListener('click', () => {
      const v = this.fileVideo;
      v.pause();
      v.currentTime = Math.max(0, v.currentTime - FRAME_STEP);
    });
    this.stepFwdBtn.addEventListener('click', () => {
      const v = this.fileVideo;
      v.pause();
      v.currentTime = Math.min(v.duration || Infinity, v.currentTime + FRAME_STEP);
    });
    const tick = () => {
      if (this.source === 'file') this.timeReadout.textContent = this.fileVideo.currentTime.toFixed(2) + 's';
      requestAnimationFrame(tick);
    };
    tick();

    // Ground truth
    this.markBtn.addEventListener('click', () => {
      this.metrics.markGroundTruthRep(this.def.repKey, this._nowTs());
      this._updateGtReadout();
    });
    this.undoBtn.addEventListener('click', () => {
      this.metrics.groundTruth[this.def.repKey].pop();
      this._updateGtReadout();
    });
    this.plankGtBtn.addEventListener('click', () => {
      const t = this._nowTs();
      if (this.metrics.isPlankGroundTruthRunning()) {
        this.metrics.stopPlankGroundTruth(t);
      } else {
        this.metrics.startPlankGroundTruth(t);
      }
      this._syncPlankGtButton();
    });

    // Report
    this.reportBtn.addEventListener('click', () => this._showReport());
    this.downloadBtn.addEventListener('click', () => {
      if (this.reportOutput.hidden) this._showReport();
      downloadJSON(this.reportOutput.dataset.json, `exercise-counter-${this.def.id}-${this.source === 'file' ? 'replay' : 'live'}`);
    });
  }

  // ---------- helpers ----------

  get video() {
    return this.source === 'file' ? this.fileVideo : this.camVideo;
  }

  /** Timestamp used for ground truth, system events, and plank duration. */
  _nowTs() {
    return this.source === 'file' ? this.fileVideo.currentTime * 1000 : performance.now();
  }

  _updateGtReadout() {
    if (!this.def.repKey) return;
    this.gtReadout.textContent = `True reps marked: ${this.metrics.groundTruth[this.def.repKey].length}`;
  }

  _syncPlankGtButton() {
    const running = this.metrics.isPlankGroundTruthRunning();
    this.plankGtBtn.textContent = running ? 'Stop True Plank Timer' : 'Start True Plank Timer';
    this.plankGtBtn.classList.toggle('active-timer', running);
  }

  _setBadge(text) {
    this.badge.textContent = text;
  }

  _renderStats(status) {
    this.statValue.textContent = this.tracker.displayValue();
    this.statStatus.textContent = status;
    if (this.def.hasForm) this._renderForm();
  }

  /** Score any rep still waiting on its lockout, then refresh the form section. */
  _flushAndRender() {
    if (this.tracker.flush) this.tracker.flush();
    this._renderStats(this.statStatus.textContent);
  }

  _renderForm() {
    // Only rebuild the table when a rep was added/scored/reset (not every frame).
    if (this.tracker.formVersion === this.lastFormVersion) return;
    this.lastFormVersion = this.tracker.formVersion;

    const form = this.tracker.getFormReport();
    this.tallyPerfect.textContent = form.counts.perfect;
    this.tallyAverage.textContent = form.counts.average;
    this.tallyBad.textContent = form.counts.bad;
    this.avgScoreEl.textContent = form.averageScore === null ? '–' : form.averageScore.toFixed(0);

    const reps = form.reps;
    if (reps.length === 0) {
      this.lastRepEl.textContent = 'No reps scored yet.';
      this.lastRepEl.className = 'last-rep';
    } else {
      const last = reps[reps.length - 1];
      this.lastRepEl.textContent = `Rep ${last.n}: ${last.grade.toUpperCase()}` + (last.score !== null ? ` (${last.score.toFixed(0)})` : '') + ` — ${last.issue}`;
      this.lastRepEl.className = `last-rep grade-${last.grade}`;
    }

    const deg = (v) => (v === null || v === undefined ? '–' : v.toFixed(0) + '°');
    this.repRows.replaceChildren();
    for (const r of [...reps].reverse()) {
      const tr = document.createElement('tr');
      const cells = [
        r.n,
        r.grade,
        r.score === null ? '–' : r.score.toFixed(0),
        deg(r.minElbow),
        deg(r.minBodyLine),
        deg(r.minKnee),
        deg(r.maxElbow),
        r.issue,
      ];
      cells.forEach((text, i) => {
        const td = document.createElement('td');
        td.textContent = text;
        if (i === 1) td.className = `grade-${r.grade}`;
        tr.append(td);
      });
      this.repRows.append(tr);
    }
  }

  _updateButtons() {
    const isFile = this.source === 'file';
    this.srcWebcamBtn.classList.toggle('active', !isFile);
    this.srcFileBtn.classList.toggle('active', isFile);
    this.srcWebcamBtn.setAttribute('aria-pressed', String(!isFile));
    this.srcFileBtn.setAttribute('aria-pressed', String(isFile));
    this.webcamControls.hidden = isFile;
    this.fileControls.hidden = !isFile;
    this.scrubControls.hidden = !isFile;
    this.camVideo.hidden = isFile;
    this.fileVideo.hidden = !isFile;
    this.videoWrap.dataset.source = this.source;

    const camRunning = this.running && !isFile;
    this.startCamBtn.disabled = camRunning;
    this.stopCamBtn.disabled = !camRunning;
    this.runBtn.disabled = !this.fileLoaded || this.passRunning;
    this.fileInput.disabled = this.passRunning;
    this.rateSelect.disabled = this.passRunning;
    this.srcWebcamBtn.disabled = this.running;
    this.srcFileBtn.disabled = this.running;
    [this.playPauseBtn, this.stepBackBtn, this.stepFwdBtn].forEach((b) => (b.disabled = !this.fileLoaded || this.passRunning));
  }

  _applySource() {
    this._updateButtons();
    const v = this.video;
    if (v.videoWidth) {
      this.canvas.width = v.videoWidth;
      this.canvas.height = v.videoHeight;
    }
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this._setBadge(this.source === 'webcam' ? 'Camera off' : this.fileLoaded ? 'Ready — run a detection pass' : 'Load a video to begin');
  }

  // ---------- tab lifecycle ----------

  activate() {
    this.isActive = true;
    this.root.hidden = false;
  }

  /** Called when the user switches to another tab. Keeps counts + ground truth. */
  deactivate() {
    this.isActive = false;
    this.root.hidden = true;
    if (this.running && this.source === 'webcam') this.stopCamera();
    if (this.passRunning) this._abortPass('stopped — switched tabs');
    this.fileVideo.pause();
  }

  setSource(src) {
    if (this.running || src === this.source) return;
    this.source = src;
    this._applySource();
    this._renderStats('idle');
  }

  // ---------- webcam ----------

  async startCamera() {
    if (this.running) return;
    this.events = { startClicked: performance.now() };
    this.firstPoseRecorded = false;
    this.startCamBtn.disabled = true;
    this.startCamBtn.textContent = 'Loading…';
    this._setBadge('Loading model…');
    try {
      await this.engine.ensureLoaded();
      this.events.modelReady = performance.now();

      this.camStream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480 },
        audio: false,
      });
      const v = this.camVideo;
      v.srcObject = this.camStream;
      await new Promise((resolve) => {
        v.onloadedmetadata = () => resolve();
      });
      await v.play();

      this.canvas.width = v.videoWidth;
      this.canvas.height = v.videoHeight;
      this.drawingUtils = new DrawingUtils(this.ctx);
      this.events.sourceReady = performance.now();

      this.engine.beginStream();
      this.streamStartPerf = performance.now();
      this.lastVideoTime = -1;
      this.running = true;
      this._setBadge('Detecting…');
      this.startCamBtn.textContent = 'Start Camera';
      this._updateButtons();
      requestAnimationFrame(this._loop);
    } catch (err) {
      console.error(err);
      this._setBadge('Camera/model error — see console');
      this.startCamBtn.textContent = 'Start Camera';
      this._releaseCamera();
      this.running = false;
      this._updateButtons();
    }
  }

  _releaseCamera() {
    if (this.camStream) {
      this.camStream.getTracks().forEach((t) => t.stop());
      this.camStream = null;
    }
    this.camVideo.srcObject = null;
  }

  stopCamera() {
    this.running = false;
    this._releaseCamera();
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this._setBadge('Camera off');
    this._updateButtons();
    this._flushAndRender();
  }

  // ---------- file replay ----------

  _onFileSelected(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = URL.createObjectURL(file);
    this.fileLoaded = false;
    this.fileLabel.textContent = file.name;
    this.fileName = file.name;

    const v = this.fileVideo;
    v.onloadedmetadata = () => {
      this.canvas.width = v.videoWidth;
      this.canvas.height = v.videoHeight;
      this.drawingUtils = new DrawingUtils(this.ctx);
      this.fileLoaded = true;
      this.firstPoseRecorded = false;
      this.resetAll(); // new footage = new experiment (old ground truth doesn't apply)
      this._setBadge('Ready — run a detection pass');
      this.passStatus.textContent = 'not run';
      this._updateButtons();
    };
    v.src = this.objectUrl;
    v.load();
    this._updateButtons();
  }

  async startDetectionPass() {
    if (!this.fileLoaded || this.passRunning) return;
    this.events = { startClicked: performance.now() };
    this.firstPoseRecorded = false;
    this.runBtn.textContent = 'Loading model…';
    this.runBtn.disabled = true;
    try {
      await this.engine.ensureLoaded();
    } catch (err) {
      console.error(err);
      this.runBtn.textContent = 'Run Detection Pass';
      this._setBadge('Model failed to load — see console');
      this._updateButtons();
      return;
    }
    this.events.modelReady = performance.now();
    this.events.sourceReady = this.events.modelReady; // file is already loaded

    // A new pass re-derives the system's detections only; ground truth is kept
    // so the same footage can be re-scored after a code change.
    this.tracker.reset();
    this.metrics.resetSystemDetections();
    this.engine.beginStream();
    this.lastVideoTime = -1;

    this.passRunning = true;
    this.running = true;
    const v = this.fileVideo;
    v.controls = false;
    v.muted = true;
    v.playbackRate = parseFloat(this.rateSelect.value) || 1;
    this.passStatus.textContent = 'running…';
    this.runBtn.textContent = 'Running…';
    this._setBadge('Detecting…');
    this._updateButtons();

    const begin = () => {
      v.play();
      requestAnimationFrame(this._loop);
    };
    // Setting currentTime = 0 when already at 0 never fires 'seeked', so start
    // right away in that case; otherwise wait for 'seeked' with a safety timeout.
    const alreadyAtStart = v.currentTime === 0;
    v.currentTime = 0;
    if (alreadyAtStart) {
      begin();
    } else {
      let started = false;
      const go = () => {
        if (started) return;
        started = true;
        v.removeEventListener('seeked', go);
        clearTimeout(timer);
        begin();
      };
      v.addEventListener('seeked', go);
      const timer = setTimeout(go, 500);
    }
  }

  _abortPass(message) {
    this.fileVideo.pause();
    this._endPass(message);
  }

  _finishPass() {
    this._endPass(`complete — ${this.tracker.displayValue()}`);
  }

  _endPass(message) {
    this.passRunning = false;
    this.running = false;
    this.fileVideo.controls = true;
    this.runBtn.textContent = 'Run Detection Pass';
    this.passStatus.textContent = message;
    this._setBadge('Pass finished');
    this._updateButtons();
    this._flushAndRender();
  }

  // ---------- per-frame loop ----------

  _loop = () => {
    if (!this.running || !this.isActive) return;

    const frameStart = performance.now();
    const v = this.video;

    if (v.currentTime !== this.lastVideoTime && !v.paused) {
      this.lastVideoTime = v.currentTime;
      this._processFrame();
    }

    this.metrics.recordFrameBusyTime(performance.now() - frameStart, frameStart);
    if (frameStart - this.lastMemorySampleAt > 1000) {
      this.metrics.sampleMemory();
      this.lastMemorySampleAt = frameStart;
    }

    if (this.source === 'file' && v.ended) {
      this._finishPass();
      return;
    }
    requestAnimationFrame(this._loop);
  };

  _processFrame() {
    const v = this.video;
    const isFile = this.source === 'file';
    const tMs = isFile ? v.currentTime * 1000 : performance.now();
    const sourceMs = isFile ? v.currentTime * 1000 : performance.now() - this.streamStartPerf;

    const { result, inferenceMs } = this.engine.detect(v, sourceMs);
    this.metrics.recordInference(inferenceMs);

    this.ctx.save();
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    let status;
    const hasPose = result.landmarks && result.landmarks.length > 0;
    if (hasPose) {
      if (!this.firstPoseRecorded) {
        this.events.firstPose = performance.now();
        this.firstPoseRecorded = true;
      }
      const img = result.landmarks[0];
      this.drawingUtils.drawLandmarks(img, { radius: 3 });
      this.drawingUtils.drawConnectors(img, PoseLandmarker.POSE_CONNECTIONS);

      // World landmarks (metric 3D) are much less sensitive to camera angle.
      const features = extractTabFeatures(result.worldLandmarks && result.worldLandmarks[0]);
      this._updateDebug(features);
      const out = this.tracker.update(features, tMs);
      if (out.rep && this.def.repKey) this.metrics.markSystemRep(this.def.repKey, tMs);
      status = out.status;
    } else {
      status = this.tracker.update(null, tMs).status;
    }

    this.ctx.restore();
    this._renderStats(status);
  }

  _updateDebug(features) {
    for (const { key } of this.def.debug) {
      const val = features ? features[key] : null;
      this.debugEls[key].textContent = val === null || val === undefined || Number.isNaN(val) ? '–' : val.toFixed(0) + '°';
    }
  }

  // ---------- resets ----------

  /** Clears counts and system detections; KEEPS ground-truth marks. */
  resetCounts() {
    if (this.running) return;
    this.tracker.reset();
    this.metrics.resetSystemDetections();
    this._renderStats('idle');
    this.reportOutput.hidden = true;
  }

  /** Clears everything for this tab: counts, detections, ground truth, report. */
  resetAll() {
    this.tracker.reset();
    this.metrics.resetExperimentData();
    this._renderStats('idle');
    this._updateGtReadout();
    this._syncPlankGtButton();
    this.reportOutput.hidden = true;
    this.reportOutput.textContent = '';
    delete this.reportOutput.dataset.json;
  }

  // ---------- report ----------

  _startupMetrics() {
    const e = this.events;
    const diff = (a, b) => (e[a] != null && e[b] != null ? e[b] - e[a] : null);
    return {
      modelLoadMs: this.engine.modelLoadMs,
      sourceReadyMs: diff('modelReady', 'sourceReady'),
      timeToFirstPoseMs: diff('startClicked', 'firstPose'),
    };
  }

  _showReport() {
    const isFile = this.source === 'file';
    const meta = collectPanelMeta(this.root, {
      exercise: this.def.exerciseName,
      sourceType: isFile ? 'replay' : 'live',
      algorithm: ALGORITHM_TAG,
      ...(isFile && this.fileName ? { fileName: this.fileName } : {}),
    });
    const plankMs = this.tracker.plankElapsedMs;
    const form = this.def.hasForm ? this.tracker.getFormReport() : undefined;
    this._renderStats(this.statStatus.textContent);
    const r = buildTabReport(this.def, this.metrics, plankMs, meta, this._nowTs(), this._startupMetrics(), form);
    this.reportOutput.textContent = formatTabReport(r, this.def);
    this.reportOutput.dataset.json = JSON.stringify(r, null, 2);
    this.reportOutput.hidden = false;
  }
}
