# Workout Tabs — add-on files

A tabbed version of the counter: **Pushups / Situps / Plank**, one tab each. There is no
auto-detection, so resting in a plank between pushups can't confuse anything.

Your existing pages (`index.html`, `replay.html`) and all existing `src/` files are untouched
and keep working exactly as before.

## Where the files go

Copy these into your local project folder, keeping the same folder structure:

```
exercise-counter/
├── workouts.html              <- NEW
├── vite.config.js             <- REPLACES your current one (only adds a "workouts" entry)
└── src/
    └── tabs/                  <- NEW folder
        ├── workouts.js
        ├── tabPanel.js
        ├── engine.js
        ├── trackers.js
        ├── features.js
        ├── pushupForm.js      <- NEW (form scoring rules + thresholds)
        ├── exerciseTabs.js
        ├── tabReport.js
        └── tabs.css
```

`vite.config.js` is the only existing file you overwrite. It makes `http://localhost:5173/`
open the tabbed page directly on the Pushups tab (see "Removing the old all-in-one page").

Then run as usual:

```bash
npm run dev
```

Open `http://localhost:5173/`. It lands on the Pushups tab (`#situp` and `#plank` also work as links).

## Removing the old all-in-one page

`localhost:5173/` now opens `workouts.html` (Pushups tab) because the new `vite.config.js`
redirects `/` and `/index.html` to it. Nothing else is needed. The old page's nav links are
gone from the new page.

To delete the old auto-detect code for good (optional, safe because the "Baseline v0 code"
commit in git keeps it forever), run this from the project folder:

```bash
rm index.html replay.html src/main.js src/replay.js src/classifier.js src/report.js
```

Keep `pose.js`, `counters.js`, `metrics.js` and `style.css` — the tabs import them.
Don't run the `rm` line until the new `vite.config.js` is in place, otherwise `/` has nothing to
redirect from.

## Pushup form quality

Every rep is counted (counting rules unchanged). Each counted rep is also scored 0-100 from
four things measured over that rep, then labelled Perfect / Average / Bad:

| Measure | What it is | Perfect at | Zero at | Weight |
|---|---|---|---|---|
| Depth | lowest elbow angle | 85° or lower | 110° or higher | 35% |
| Body line | worst shoulder-hip-ankle angle (hips sagging or piking) | 170°+ | 140° or lower | 30% |
| Legs | worst knee angle | 170°+ | 140° or lower | 20% |
| Lockout | highest elbow angle at the top | 170°+ | 150° or lower | 15% |

Each measure slides linearly between "perfect" and "zero", the four are combined by weight, then:
**85+ = Perfect, 65-84 = Average, under 65 = Bad.** The weakest measure is named as the rep's
issue. A joint that can't be seen during a rep is skipped, not penalised.

All of these numbers are in `src/tabs/pushupForm.js` (`FORM_CONFIG`). They're starting values:
check them against your footage using the per-rep table (shown under the Pushups tab) and the
`form` section of the downloaded JSON, which lists the raw angles for every rep.

## What's reused vs. new

Reused unchanged (imported from your existing code):

- `src/pose.js` — landmark angles (elbow, hip, knee, body line)
- `src/counters.js` — `PushupCounter`, `SitupCounter`, `PlankTimer`
- `src/metrics.js` — ground-truth matching, precision/recall/F1, inference time, etc.
- `src/style.css` — base look

Because the counters and metrics are shared, any threshold you tune in `counters.js` affects
both the baseline pages and the tabs. Compare baseline vs. tabs reports by the
`meta.algorithm` field (`tabs-v1` here).

New:

| File | Job |
|---|---|
| `exerciseTabs.js` | One entry per tab (label, which features to show, which tracker). Add a new exercise by adding an entry + a tracker. |
| `trackers.js` | `PushupTracker`, `SitupTracker`, `PlankTracker` — each only knows its own exercise. |
| `tabPanel.js` | Everything inside one tab: webcam or video-file source, counts, ground truth, report. |
| `engine.js` | One shared MediaPipe model for all tabs, with timestamp handling for switching sources. |
| `features.js` | Adds **torso tilt** (how horizontal the body is) on top of the existing angles. |
| `tabReport.js` | Per-tab report (same metrics and JSON field names as baseline, one exercise only). |

## How each tab behaves

- **Pushups** — a rep = elbow angle below 100° then back above 155° (same rule as baseline).
  A plank rest just reads as "arms straight".
- **Situps** — same adaptive hip-angle counter as baseline.
- **Plank** — with no classifier, the tab needs its own "am I in a plank?" rule: body line
  ≥ 155°, knee ≥ 160°, torso within 35° of horizontal, held for 8 frames. The torso-tilt
  check is what stops standing upright from being timed. Tunable at the top of
  `trackers.js` (`PLANK_*` constants); the Plank tab's debug panel shows the live values.

## Things that work per tab

- Each tab has its own **webcam / video file** toggle, counts, ground truth, and report, so
  nothing mixes between exercises.
- Switching tabs stops any running camera or detection pass but **keeps** counts and
  ground-truth marks.
- **Undo Last Mark** button for mis-tapped ground truth.
- The exercise is filled into the report automatically from the tab (no dropdown needed).

## Known limits

- Tested here with synthetic landmark data and a headless-browser UI check. I couldn't run a
  live webcam or real MediaPipe model in my environment, so the first real run on your
  footage is the true test — especially the **Plank thresholds** and the torso-tilt value.
- The Situp and Pushup tabs have no posture gate (any arm bend / hip fold counts), by design,
  since the tab already says what you're doing.
