#!/usr/bin/env python3
"""Print what the JVM unit tests actually did, and fail when that is not provable.

Gradle prints nothing for a passing test at the log level CI uses: a green
`:app:testDebugUnitTest` says the task ran, not which tests it ran. That is the difference between
"the suite is green" and "this assertion was checked", and it is invisible in the job log. This
reads the JUnit XML Gradle writes for every test class and prints one line per class, so the log
carries the answer.

It fails loudly in four cases, because each one means the evidence is missing rather than fine:

  * no results directory - the tests never ran (a compile error upstream looks like this)
  * a class with zero tests, or whose tests all skipped - the class compiled and nothing in it
    executed; a skipped test is not coverage
  * a required class with no result file - the test this change depends on did not run at all
  * any failure or error - Gradle already failed, but the summary should say where

Usage:
    unit-test-report.py app/build/test-results/testDebugUnitTest \
        --require com.example.ui.screens.AccountDeletedGateTest
"""
from __future__ import annotations

import argparse
import os
import sys
import xml.etree.ElementTree as ET


def read_results(results_dir):
    """Every test class in the directory, as (class name, tests, failures, errors, skipped)."""
    rows = []
    for name in sorted(os.listdir(results_dir)):
        if not (name.startswith("TEST-") and name.endswith(".xml")):
            continue
        path = os.path.join(results_dir, name)
        try:
            root = ET.parse(path).getroot()
        except ET.ParseError as exc:
            raise SystemExit(f"{path}: not readable as JUnit XML ({exc})")
        suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
        for suite in suites:
            class_name = suite.get("name") or name[len("TEST-"):-len(".xml")]
            tests = int(suite.get("tests") or 0)
            failures = int(suite.get("failures") or 0)
            errors = int(suite.get("errors") or 0)
            skipped = int(suite.get("skipped") or 0)
            rows.append((class_name, tests, failures, errors, skipped))
    return rows


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("results_dir", nargs="?", default="app/build/test-results/testDebugUnitTest")
    parser.add_argument(
        "--require",
        action="append",
        default=[],
        metavar="CLASS",
        help="a test class whose result must be present and non-empty (repeatable)",
    )
    args = parser.parse_args(argv)

    if not os.path.isdir(args.results_dir):
        print(
            f"::error::No unit-test results at {args.results_dir}. "
            "The tests did not run, so nothing about them is proven by this job."
        )
        return 1

    rows = read_results(args.results_dir)
    if not rows:
        print(
            f"::error::No TEST-*.xml files under {args.results_dir}. "
            "The tests did not run, so nothing about them is proven by this job."
        )
        return 1

    width = max(len(r[0]) for r in rows)
    print(f"{'class'.ljust(width)}  tests  failures  errors  skipped")
    for class_name, tests, failures, errors, skipped in rows:
        print(f"{class_name.ljust(width)}  {tests:5d}  {failures:8d}  {errors:6d}  {skipped:7d}")
    total = sum(r[1] for r in rows)
    skipped_total = sum(r[4] for r in rows)
    print(f"{'total'.ljust(width)}  {total:5d}  {sum(r[2] for r in rows):8d}  {sum(r[3] for r in rows):6d}  {skipped_total:7d}")
    print(f"{len(rows)} test classes, {total} tests, {total - skipped_total} executed")

    problems = []
    by_class = {r[0]: r for r in rows}
    for class_name, tests, failures, errors, skipped in rows:
        # Skipped is not executed. A class whose tests all skip itself - an assumeTrue that is
        # false, a missing device feature - has a result file and a test count and still proves
        # nothing, and a log that counted it as coverage would be the same lie as counting a
        # compiled class as a run test.
        executed = tests - skipped
        if executed <= 0:
            problems.append(
                f"{class_name}: {tests} tests, {skipped} skipped, so nothing in it executed"
            )
        if failures or errors:
            problems.append(f"{class_name}: {failures} failures, {errors} errors")
    for required in args.require:
        row = by_class.get(required)
        if row is None:
            problems.append(f"{required}: no result file, so this test did not run")
        elif row[1] - row[4] <= 0:
            problems.append(f"{required}: present, but all {row[1]} of its tests were skipped")

    if problems:
        for problem in problems:
            print(f"::error::{problem}")
        return 1

    for required in args.require:
        print(f"required and run: {required} ({by_class[required][1]} tests)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
