import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

/**
 * One shared PoseLandmarker for the whole page (all tabs).
 *
 * Why shared: loading the model is slow, and only one tab is ever running
 * detection at a time, so there's no reason to load it three times.
 *
 * Timestamp rule: MediaPipe's detectForVideo() needs timestamps that strictly
 * increase for the whole life of the landmarker. Tabs, webcam sessions, and
 * replay passes all restart their own clocks, so each new "stream" calls
 * beginStream(), which shifts that stream's clock to start after everything
 * fed so far. (Same idea as the two-timeline trick in the baseline replay.js,
 * just centralized here so every tab gets it for free.)
 */
export class PoseEngine {
  constructor() {
    this.landmarker = null;
    this.loadPromise = null;
    this.modelLoadMs = null;
    this.delegate = null;
    this.status = 'Model: not loaded yet';
    this.statusListeners = [];
    this.lastTs = -1;
    this.streamOffset = 0;
  }

  onStatus(fn) {
    this.statusListeners.push(fn);
    fn(this.status);
  }

  _setStatus(text) {
    this.status = text;
    this.statusListeners.forEach((fn) => fn(text));
  }

  get ready() {
    return this.landmarker !== null;
  }

  /** Safe to call repeatedly; the model only loads once. */
  ensureLoaded() {
    if (!this.loadPromise) {
      this.loadPromise = this._load().catch((err) => {
        this.loadPromise = null; // allow a retry after a failure
        this._setStatus('Model: failed to load — see console');
        throw err;
      });
    }
    return this.loadPromise;
  }

  async _load() {
    const t0 = performance.now();
    this._setStatus('Model: loading…');
    const vision = await FilesetResolver.forVisionTasks(WASM_URL);

    const make = (delegate) =>
      PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
      });

    try {
      this.landmarker = await make('GPU');
      this.delegate = 'GPU';
    } catch (gpuErr) {
      console.warn('GPU delegate failed, falling back to CPU', gpuErr);
      this.landmarker = await make('CPU');
      this.delegate = 'CPU';
    }

    this.modelLoadMs = performance.now() - t0;
    this._setStatus(`Model: ready (${this.delegate}, loaded in ${Math.round(this.modelLoadMs)} ms)`);
  }

  /** Call once at the start of every webcam session or replay pass. */
  beginStream() {
    this.streamOffset = this.lastTs + 1;
  }

  /**
   * Run pose detection on the current frame of `video`.
   * sourceMs = ms since this stream began (webcam), or the video's own
   * currentTime * 1000 (replay).
   */
  detect(video, sourceMs) {
    let ts = this.streamOffset + sourceMs;
    if (ts <= this.lastTs) ts = this.lastTs + 1;
    const t0 = performance.now();
    const result = this.landmarker.detectForVideo(video, ts);
    const inferenceMs = performance.now() - t0;
    this.lastTs = ts;
    return { result, inferenceMs };
  }
}
