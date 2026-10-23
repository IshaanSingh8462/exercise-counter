# Exercise Counter (Pushup / Situp / Plank)

Browser-based rep/duration counter using MediaPipe's Pose Landmarker, with two modes:

- **Live** (`index.html`) — webcam, real time.
- **Replay** (`replay.html`) — upload a recorded clip, run it through the exact same
  detection pipeline, and mark ground truth on the video's own timeline for accuracy
  experiments.

## Setup

```bash
npm install
npm run dev
```

Open the printed local URL (usually `http://localhost:5173`) for the live page, or
`http://localhost:5173/replay.html` for the replay page (there's also a link between
the two in the header of each).

## Recording footage for replay mode

- **Best format: MP4, H.264 video, yuv420p.** This decodes reliably in every
  Chromium-based browser. WebM (VP9) also works well. Avoid HEVC/H.265 and unusual
  MOV variants — Chrome/Edge on Windows and Linux frequently can't decode them.
- **Fixed frame rate** (e.g. 30fps) across all recordings, so "pace" comparisons
  aren't confounded by frame-rate differences.
- **Fixed resolution** (e.g. 1280×720) across all recordings, since resolution isn't
  a variable in the test matrix — treat it as a controlled constant, not something
  that varies incidentally based on which device recorded which clip.

## How the replay page works

1. **Load Model** — loads the MediaPipe pose model once.
2. **Choose a video file.**
3. **Run Detection Pass** — plays the video forward once (at the speed you pick — 0.5x
   to 2x) through the same classifier/counter pipeline as the live page, populating
   system-detected rep counts and timestamps.
4. **Mark ground truth** — independently of the detection pass, use the scrub
   controls (play/pause, frame step, or just drag the native video scrubber) to find
   the exact moment each real rep completes, and tap "Mark True Pushup/Situp Rep" (or
   start/stop the true plank timer). You can do this before, after, or interleaved
   with the detection pass — ground truth and system detections are both keyed to
   the video's own position, not wall-clock time, so they line up regardless of
   playback speed or order of operations.
5. **Generate Metrics Report** — matches ground truth against system detections
   (within a tolerance window) to compute precision/recall/F1/TP/FP/FN, same as live.

### Re-testing the same footage after a code change

Click **Run Detection Pass** again any time (e.g. after editing `classifier.js` and
reloading the page) — this clears only the system's detections and re-derives them,
**your ground truth marks are preserved**. That's what makes a clean before/after
comparison possible: mark ground truth once per clip, then re-run detection each time
you change the algorithm, and diff the resulting JSON reports.

**Reset Ground Truth + Counts** clears everything (for a genuinely fresh experiment
on the same clip). Loading a *new* video file also does a full reset, since old
ground truth doesn't apply to new footage.

### Why detection timestamps and ground-truth timestamps are separate

MediaPipe's `detectForVideo()` requires a strictly increasing timestamp for the life
of the model instance. Re-running a pass means seeking back to 0 (which would
otherwise violate that), and free scrubbing for ground truth would too. So the app
uses two timelines internally: an always-increasing counter fed only to the pose
model (jumps forward by a large offset each pass so it never collides with a
previous pass), and the video's actual `currentTime` for everything the app's own
metrics care about (system rep events, ground truth events, plank duration). You
don't need to think about this to use the tool — it's why re-running passes and
scrubbing freely both just work.

## Test-condition tagging

Both pages have a "Test Condition" form (exercise, person, camera angle/distance,
lighting, pace, background, clothing, occlusion, target rep count, notes) matching
the experiment matrix. Fill it in before generating a report and it's embedded in
the downloaded JSON, so each file is self-describing — useful for building an
experiment log across many runs.

## How detection works

- **Pose estimation**: `@mediapipe/tasks-vision`'s `PoseLandmarker` runs in the
  browser (WASM/GPU). Model and WASM runtime load from a CDN on first run (cached
  afterward).
- **Skeleton overlay**: drawn on a `<canvas>` using MediaPipe's own `DrawingUtils`
  from the 2D image-space landmarks (needed for pixel-accurate drawing).
- **Classification/counting** uses MediaPipe's **world landmarks** (metric 3D
  coordinates), not the 2D image landmarks — this matters because 2D angles get
  distorted by camera perspective/foreshortening depending on how the body is
  oriented relative to the camera, which was the root cause of an earlier
  situp/pushup misclassification bug.
- **Mode detection** (`src/classifier.js`): every frame, we compute (smoothed over a
  5-frame rolling average) the knee angle and the shoulder-hip-ankle "body line"
  angle. Bent knees + a folded hip is checked **first** and is a strong, reliable
  signature for situp — it takes priority over the straight-body check, so a noisy
  single-frame "straight" reading can't misclassify a situp as a pushup/plank.
  Straight legs + a straight body line means pushup or plank; between those two, we
  look at whether the elbow angle has been actively oscillating recently (pushup) or
  holding steady (plank). A candidate mode has to win ~8 consecutive frames before
  the displayed mode actually switches, so it doesn't flicker on single noisy frames.
- **Rep counting** (`src/counters.js`): hysteresis state machines.
  - Pushup: elbow angle below 100° (down) then back above 155° (up) = one rep.
  - Situp: **adaptive** — tracks your own observed min/max hip angle during the
    session and sets the up/down thresholds as a fraction of your actual range of
    motion, instead of requiring everyone to hit one fixed angle (which under-counts
    shallower crunches).
  - Plank: timer accumulates while mode == plank; a brief (1.2s) detection dropout
    doesn't reset it.

## Metrics captured (`src/metrics.js`, shared report format in `src/report.js`)

| Metric | Source |
|---|---|
| Avg / min / max inference time | Automatic — timed around every `detectForVideo()` call |
| Startup time, time to first pose | Automatic — timestamped from model-load click through model ready → video/camera ready → first detected pose |
| Accuracy, precision, recall, F1, TP/FP/FN | From matching your "mark true rep" timestamps against system-detected rep timestamps within a tolerance window (standard event-detection scoring; there's no meaningful "true negative" here, so "accuracy" = TP/(TP+FP+FN)) |
| Avg detection latency | Average time offset between a matched ground-truth rep and when the system detected it |
| Plank duration accuracy | Ground-truth start/stop timer vs. the system's plank timer |
| CPU usage | Browsers don't expose real system CPU% to JS — reported as "main-thread load," the % of wall-clock time the tab spends on inference + processing per second. Honest proxy, not literal CPU% |
| RAM usage | `performance.memory` (Chrome/Edge only) — JS heap only, not total process memory (WASM/GPU buffers aren't included) |

Click **Generate Metrics Report** any time, or **Download JSON** to log results
across runs.

## Tuning

Thresholds are constants at the top of `src/classifier.js` and `src/counters.js`.
The debug panel (elbow/hip/knee/body-line angles) shows exactly what the classifier
sees, which is the fastest way to figure out what to adjust if detection misfires
for a particular camera angle, distance, or body proportions.

## Known limitations

- Works best with the camera roughly to the side of the subject, since that's where
  shoulder/hip/ankle/elbow/knee angles are all clearly visible.
- Single person only (`numPoses: 1`) — a second person walking through frame is a
  known failure mode, not handled specially.
- Tested against a single subject; no claims about generalization across different
  body types, proportions, or skin tones (a well-known bias axis in pose estimation)
  should be drawn from a single-person test matrix.
- Detection during a replay pass only samples frames the browser actually decodes at
  the chosen playback rate — very high playback speeds may skip frames the live
  camera pipeline wouldn't.
