"""
Dumb baseline: "always guess the typical (median) answer for that exercise."

Your real counter has to beat these numbers to prove it's actually doing something.

HOW TO USE
1. In your spreadsheet, make a sheet with exactly these 3 columns (row 1 = headers):
       video,exercise,true_value
   - video:      the video file name, e.g. pushup_side_01
   - exercise:   pushup, situp, or plank   (lowercase)
   - true_value: true rep count for pushup/situp, true seconds for plank
2. File > Download > CSV, and save it as labels.csv next to this script.
3. In a terminal, run:   python3 dumb_baseline.py labels.csv
"""
import csv
import statistics
import sys
from collections import defaultdict

path = sys.argv[1] if len(sys.argv) > 1 else "labels.csv"

by_exercise = defaultdict(list)
with open(path, newline="") as f:
    for row in csv.DictReader(f):
        by_exercise[row["exercise"].strip().lower()].append(float(row["true_value"]))

print(f"{'exercise':<10}{'clips':>6}{'guess':>8}{'MAE':>8}{'MAPE %':>9}")
for exercise, truths in sorted(by_exercise.items()):
    guess = statistics.median(truths)
    errors = [abs(guess - t) for t in truths]
    mae = sum(errors) / len(errors)
    mape = 100 * sum(e / t for e, t in zip(errors, truths) if t) / len(truths)
    print(f"{exercise:<10}{len(truths):>6}{guess:>8.1f}{mae:>8.2f}{mape:>9.1f}")

print()
print("MAE = average error (in reps or seconds). Your counter should score LOWER than this.")
print("If MAE here is 0.00, your clips are too similar: record different rep counts.")
