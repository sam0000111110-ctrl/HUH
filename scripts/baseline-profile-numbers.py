#!/usr/bin/env python3
"""Turn macrobenchmark's JSON output into the numbers a person can read.

Called by .github/workflows/baseline-profile.yml with the directory the run collected the
`*benchmarkData.json` files into. Prints markdown on stdout: one row per metric per benchmark, and,
when both the with-profile and the without-profile run are present, the difference between their
medians.

It reads whatever the benchmark wrote rather than re-deriving anything: if a metric is missing, the
row is missing, and the workflow's published numbers say so instead of showing a number nobody
measured.
"""

import json
import pathlib
import sys

# The two tests in StartupBenchmarks.kt, in the order they are reported.
BEFORE = "startupNoCompilation"
AFTER = "startupWithBaselineProfile"


def load(directory):
    """Every benchmark entry from every benchmarkData.json under `directory`."""
    entries = []
    for path in sorted(pathlib.Path(directory).rglob("*benchmarkData.json")):
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError) as exc:
            print(f"(could not read {path.name}: {exc})", file=sys.stderr)
            continue
        # The file wraps a list of benchmarks; some versions nest them under "benchmarks".
        for benchmark in data.get("benchmarks", []):
            entries.append((path.name, benchmark))
        if not data.get("benchmarks") and "metrics" in data:
            entries.append((path.name, data))
    return entries


def metrics_of(benchmark):
    return benchmark.get("metrics") or {}


def main(argv):
    if len(argv) != 2:
        print("usage: baseline-profile-numbers.py <directory>", file=sys.stderr)
        return 2
    entries = load(argv[1])
    if not entries:
        print("No benchmark JSON was produced, so there are no numbers to report.")
        return 0

    print("| Test | Metric | Iterations | min | median | max |")
    print("|---|---|---|---|---|---|")
    medians = {}
    for _, benchmark in entries:
        name = benchmark.get("name", "?")
        for metric, values in metrics_of(benchmark).items():
            runs = values.get("runs") or []
            print(
                "| {name} | {metric} | {n} | {min} | {median} | {max} |".format(
                    name=name,
                    metric=metric,
                    n=len(runs),
                    min=values.get("minimum"),
                    median=values.get("median"),
                    max=values.get("maximum"),
                )
            )
            for key in (BEFORE, AFTER):
                if key in name:
                    medians[key] = values.get("median")

    if BEFORE in medians and AFTER in medians:
        before, after = medians[BEFORE], medians[AFTER]
        if isinstance(before, (int, float)) and isinstance(after, (int, float)) and before:
            delta = before - after
            print()
            print(
                f"Median with no profile: {before} ms. Median with the profile: {after} ms. "
                f"Difference: {delta:+.1f} ms ({delta / before * 100:+.1f}%)."
            )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
