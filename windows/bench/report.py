# SPDX-License-Identifier: MPL-2.0
"""Summarize benchmark samples and compare a candidate with a baseline."""

import json
import math
from pathlib import Path
import random
import statistics

SCHEMA = 1
# Work by other programs above either limit during a measured phase makes that phase noisy.
QUIET = {"other_cpu_pct": 5.0, "disk_mb_s": 50.0}
MINIMUM = 5  # samples per configuration before a comparison can pass or fail
FIXED = {"installed_mb", "download_mb"}  # File sizes need no repeats.
METRICS = {  # name: (label, unit, digits)
    "evicted_ready_ms": ("Start with files evicted, new tab ready", "ms", 0),
    "warm_ready_ms": ("Warm start, new tab ready", "ms", 0),
    "warm_window_ms": ("Warm start, window shown", "ms", 0),
    "warm_first_paint_ms": ("Warm start, first paint", "ms", 0),
    "startup_cpu_ms": ("CPU time from launch until 20 s after ready", "ms", 0),
    "idle_cpu_ms_s": ("Idle CPU, one tab", "ms/s", 2),
    "idle_commit_mb": ("Private commit, one tab", "MiB", 0),
    "idle_working_mb": ("Private working set, one tab", "MiB", 0),
    "idle_browser_commit_mb": ("Browser process commit, one tab", "MiB", 1),
    "tabs_load_ms": ("Mean page load, 20 tabs opened in turn", "ms", 0),
    "tabs_cpu_ms_s": ("Idle CPU, 21 tabs", "ms/s", 2),
    "tabs_commit_mb": ("Private commit, 21 tabs", "MiB", 0),
    "tabs_working_mb": ("Private working set, 21 tabs", "MiB", 0),
    "installed_mb": ("Installed files", "MiB", 1),
    "download_mb": ("Compressed files to download", "MiB", 1),
    "profile_mb": ("Profile after the 20-tab session", "MiB", 1),
}


def read(path):
    result = json.loads(Path(path).read_text(encoding="utf-8"))
    if result.get("schema") != SCHEMA:
        raise ValueError(f"{Path(path).name} uses a different results format")
    return result


def noisy(load, phase=None):
    """Name the reasons a phase was disturbed. An unavailable counter is a reason too."""
    # An evicted start reads the browser from disk, so its own traffic breaks the limit.
    limits = {name: limit for name, limit in QUIET.items() if (name, phase) != ("disk_mb_s", "evicted_start")}
    reasons = [name for name, limit in limits.items() if load.get(name) is None or load[name] > limit]
    return reasons + (["compilers"] if load.get("compilers") else [])


def usable(sample, metric, quiet_only):
    """Return whether a sample has this measure and its phase was calm enough."""
    if metric not in sample["metrics"]:
        return False
    phase = sample["phases"][metric]
    return not quiet_only or phase is None or not noisy(sample["load"][phase], phase)


def values(result, config, metric, quiet_only=True):
    return [sample["metrics"][metric] for sample in result["samples"]
            if sample["config"] == config and usable(sample, metric, quiet_only)]


def quantile(ordered, fraction):
    position = (len(ordered) - 1) * fraction
    low = math.floor(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def spread(numbers):
    ordered = sorted(numbers)
    middle = statistics.median(ordered)
    return {"n": len(ordered), "median": middle, "low": quantile(ordered, 0.25), "high": quantile(ordered, 0.75),
            "min": ordered[0], "max": ordered[-1]}


def interval(baseline, candidate, rounds=4000, seed=1):
    """A 95% bootstrap interval for the change between the two medians."""
    chance = random.Random(seed)
    changes = sorted(statistics.median(chance.choices(candidate, k=len(candidate))) -
                     statistics.median(chance.choices(baseline, k=len(baseline))) for _ in range(rounds))
    return quantile(changes, 0.025), quantile(changes, 0.975)


def number(metric, value):
    return f"{value:,.{METRICS[metric][2]}f}"


def table(result, quiet_only=True):
    configs = result["settings"]["configs"]
    lines = ["| Measure | " + " | ".join(configs) + " |", "| --- |" + " ---: |" * len(configs)]
    for metric, (label, unit, _) in METRICS.items():
        cells = []
        for config in configs:
            found = values(result, config, metric, quiet_only)
            if not found:
                cells.append("—")
                continue
            stats = spread(found)
            middle = number(metric, stats["median"])
            if stats["min"] == stats["max"]:
                cells.append(middle)
            else:
                cells.append(f"{middle} ({number(metric, stats['low'])}–{number(metric, stats['high'])}, n={stats['n']})")
        if any(cell != "—" for cell in cells):
            lines.append(f"| {label} ({unit}) | " + " | ".join(cells) + " |")
    return "\n".join(lines)


def comparable(baseline, candidate):
    """List differences that make two results answer different questions."""
    problems = []
    for key in ("workload", "timings", "build_kind"):
        if baseline["settings"].get(key) != candidate["settings"].get(key):
            problems.append(key.replace("_", " "))
    # The same files can start several times faster from another drive on one computer.
    places = [result["settings"].get("location") for result in (baseline, candidate)]
    if not all(places):
        problems.append("location, which one of them does not record")
    elif places[0] != places[1]:
        problems.append("location")
    for key in sorted(baseline["machine"].keys() | candidate["machine"].keys()):
        if baseline["machine"].get(key) != candidate["machine"].get(key):
            problems.append(key.replace("_", " "))
    return problems


def allowance(budget, metric, middle):
    """The allowed increase is the larger of a share of the baseline and a fixed amount."""
    limit = budget[metric]
    return max(middle * limit.get("percent", 0) / 100, limit.get("amount", 0))


def judge(metric, baseline, candidate, limit):
    if metric not in FIXED and min(len(baseline), len(candidate)) < MINIMUM:
        return "too few quiet samples", None
    low, high = interval(baseline, candidate)
    return ("over" if low > limit else "within" if high <= limit else "unclear"), (low, high)


def compare(baseline, candidate, budgets, quiet_only=True):
    """Return (rows, passed). An unclear or missing answer never counts as a pass."""
    rows, passed = [], True
    for config, budget in budgets["regression"].items():
        for metric in budget:
            old, new = values(baseline, config, metric, quiet_only), values(candidate, config, metric, quiet_only)
            if not old or not new:
                verdict, change, limit = "missing", None, None
            else:
                limit = allowance(budget, metric, statistics.median(old))
                verdict, change = judge(metric, old, new, limit)
            passed &= verdict == "within"
            rows.append((config, metric, statistics.median(old) if old else None,
                         statistics.median(new) if new else None, change, limit, verdict))
    return rows, passed


def feature_costs(result, budgets, quiet_only=True):
    """Compare each feature with core in the same rounds, so slow drift cancels out."""
    rows, passed = [], True
    for config, budget in budgets["feature_cost"].items():
        for metric in budget:
            pairs = {}
            for sample in result["samples"]:
                if sample["config"] in ("core", config) and usable(sample, metric, quiet_only):
                    pairs.setdefault((sample["session"], sample["round"]), {}).setdefault(
                        sample["config"], []).append(sample["metrics"][metric])
            costs = [statistics.median(pair[config]) - statistics.median(pair["core"])
                     for pair in pairs.values() if len(pair) == 2]
            limit = budget[metric]["amount"]
            if not costs:
                verdict, change = "missing", None
            else:
                verdict, change = judge(metric, [0.0] * len(costs), costs, limit)
            passed &= verdict == "within"
            rows.append((config, metric, statistics.median(costs) if costs else None, change, limit, verdict, len(costs)))
    return rows, passed


def shown(metric, value):
    return "—" if value is None else number(metric, value)


def comparison_table(rows):
    lines = ["| Configuration | Measure | Baseline | Candidate | 95% interval of change | Allowed | Result |",
             "| --- | --- | ---: | ---: | ---: | ---: | --- |"]
    for config, metric, old, new, change, limit, verdict in rows:
        span = "—" if change is None else f"{number(metric, change[0])} to {number(metric, change[1])}"
        lines.append(f"| {config} | {METRICS[metric][0]} ({METRICS[metric][1]}) | {shown(metric, old)} | "
                     f"{shown(metric, new)} | {span} | {shown(metric, limit)} | {verdict} |")
    return "\n".join(lines)


def cost_table(rows):
    lines = ["| Configuration | Measure | Added to core | 95% interval | Allowed | Rounds | Result |",
             "| --- | --- | ---: | ---: | ---: | ---: | --- |"]
    for config, metric, middle, change, limit, verdict, count in rows:
        span = "—" if change is None else f"{number(metric, change[0])} to {number(metric, change[1])}"
        lines.append(f"| {config} | {METRICS[metric][0]} ({METRICS[metric][1]}) | {shown(metric, middle)} | {span} | "
                     f"{shown(metric, limit)} | {count} | {verdict} |")
    return "\n".join(lines)
