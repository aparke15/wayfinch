# SPDX-License-Identifier: MPL-2.0
"""Measure Wayfinch on Windows. See docs/performance.md.

  python windows/bench prepare --package Wayfinch.wfu
  python windows/bench run --build-kind component-dcheck --output target/bench/result.json
  python windows/bench report target/bench/result.json
  python windows/bench compare baseline.json candidate.json
"""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import sys
import time
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bench import report
from packages import MODULES, ROOT, digest, stage_browser

WORK = ROOT / "target" / "bench"
SEED = ROOT / "target" / "debug" / "examples" / "windows_recall.exe"
BUDGETS = Path(__file__).with_name("budgets.json")
MIB = 2**20
# Seconds. Changing any of these makes old results incomparable.
TIMINGS = {"idle_settle": 20, "idle": 30, "tabs": 20, "tabs_settle": 15, "tabs_idle": 15}


def package_sizes(package):
    """Read real compressed sizes from a finished package, one configuration at a time."""
    with zipfile.ZipFile(package) as archive:
        entries = [item for item in archive.infolist() if not item.is_dir()]
    result = {}
    optional = {f"packages/{name}.dll": name for name in MODULES}
    for config, expected in browser().CONFIGS.items():
        kept = [item for item in entries if item.filename not in optional or optional[item.filename] in expected]
        added = [item for item in kept if item.filename in optional]
        # An installed feature leaves its offline copy beside the active file.
        result[config] = {"download_mb": sum(item.compress_size for item in kept) / MIB,
                          "installed_mb": sum(item.file_size for item in [*kept, *added]) / MIB}
    return result


def prepare(package, work):
    """Unpack a private runtime. The package and any installed copy stay untouched."""
    app = work / "browser"
    if app.exists() or (work / "parked-modules").exists():
        raise ValueError(f"{work} already holds a runtime. Choose an empty --work folder.")
    work.mkdir(parents=True, exist_ok=True)
    source = work / "extracted"
    with zipfile.ZipFile(package) as archive:
        archive.extractall(source, [name for name in archive.namelist() if name.startswith(("browser/", "packages/"))])
    stage_browser(source / "browser", app)
    (source / "packages").replace(work / "parked-modules")
    shutil.rmtree(source)
    with Path(package).open("rb") as file:
        sealed = hashlib.file_digest(file, "sha256").hexdigest()
    (work / "build.json").write_text(json.dumps({
        "package_sha256": sealed, "chrome_dll_sha256": digest(app / "chrome.dll"), "sizes": package_sizes(package),
    }, indent=2) + "\n", encoding="utf-8")


@contextmanager
def hold(folders, owner, seconds=0):
    """Take every shared lock or none, and always give them back."""
    deadline = time.perf_counter() + seconds
    while True:
        # Look first. Taking one lock while another is busy would get in other people's way.
        while any(folder.exists() for folder in folders) and time.perf_counter() < deadline:
            time.sleep(0.5)
        taken = []
        try:
            for folder in folders:
                folder.mkdir()
                taken.append(folder)
                (folder / "owner.txt").write_text(owner + "\n", encoding="utf-8")
            break
        except OSError as error:
            # Never wait while holding only some of them.
            for folder in reversed(taken):
                shutil.rmtree(folder)
            # Windows can report a lock that is being removed as access denied.
            if not isinstance(error, (FileExistsError, PermissionError)) or time.perf_counter() >= deadline:
                raise
            time.sleep(0.2)
    try:
        yield
    finally:
        for folder in reversed(taken):
            shutil.rmtree(folder)


class Load:
    """What everything except this browser and this script did during one phase."""

    def __init__(self, job=None):
        self.job = job
        self.disk = winapi().DiskRate()
        self.compilers = winapi().compilers()
        self.before = self._read()

    def _read(self):
        return (time.perf_counter(), winapi().system_busy_ms(), self.job.cpu_ms() if self.job else 0,
                time.process_time() * 1000)

    def stop(self):
        now = self._read()
        elapsed, busy, own, script = (new - old for new, old in zip(now, self.before))
        disk = self.disk.stop()
        other = max(0, busy - own - script) / (elapsed * 1000 * os.cpu_count()) * 100
        return {"other_cpu_pct": round(other, 2), "disk_mb_s": None if disk is None else round(disk / MIB, 2),
                "compilers": max(self.compilers, winapi().compilers()),
                "available_gb": round(winapi().memory_status().AvailPhys / 2**30, 1),
                "input_idle_s": round(winapi().input_idle_s())}


def browser():
    from bench import browser as module
    return module


def winapi():
    from bench import winapi as module
    return module


def idle_cpu(running, seconds, rate):
    """CPU milliseconds used per second by all browser processes that lived through the window."""
    before, ticks, started = running.cycles(), running.job.processes_started(), time.perf_counter()
    time.sleep(seconds)
    after, elapsed = running.cycles(), time.perf_counter() - started
    used = sum(value - before.get(pid, 0) for pid, value in after.items()) / rate / elapsed
    return used, running.job.processes_started() - ticks


def evict(folders):
    """Best effort. Return how many files Windows would not release."""
    return sum(not winapi().evict(file) for folder in folders for file in folder.rglob("*") if file.is_file())


def start_only(app, data, config, kind):
    phase = f"{kind}_start"
    locked = evict([app, data]) if kind == "evicted" else 0
    time.sleep(1)
    with browser().running(app, data) as running:
        load = Load(running.job)
        _, ready = running.wait_ready()
        metrics = {f"{kind}_ready_ms": ready}
        load = load.stop()
        if kind == "warm":
            metrics |= {f"warm_{name}": value for name, value in running.startup_histograms().items()}
        time.sleep(2)
    return {"metrics": metrics, "phases": dict.fromkeys(metrics, phase), "load": {phase: load},
            "notes": {"files_not_evicted": locked} if kind == "evicted" else {}}


def session(app, data, config, site, rate):
    sample = {"metrics": {}, "phases": {}, "load": {}, "notes": {}}

    def add(phase, metrics):
        sample["metrics"] |= metrics
        sample["phases"] |= dict.fromkeys(metrics, phase)

    with browser().running(app, data) as running:
        load = Load(running.job)
        tab, ready = running.wait_ready()
        sample["load"]["session_start"] = load.stop()
        add("session_start", {"warm_ready_ms": ready} | {
            f"warm_{name}": value for name, value in running.startup_histograms().items()})
        # An attached DevTools session keeps extra objects alive in the page.
        tab.detach()
        load = Load(running.job)
        time.sleep(TIMINGS["idle_settle"])
        # Finished processes are missed, but the short-lived ones here do little work.
        add("settle", {"startup_cpu_ms": sum(running.cycles().values()) / rate})
        sample["load"]["settle"] = load.stop()
        running.check_modules(browser().CONFIGS[config])
        load = Load(running.job)
        used, started = idle_cpu(running, TIMINGS["idle"], rate)
        memory = running.memory()
        sample["load"]["idle"] = load.stop()
        sample["notes"] |= {"idle_processes": memory.pop("processes"), "idle_processes_started": started}
        add("idle", {"idle_cpu_ms_s": used} | {f"idle_{name}": value for name, value in memory.items()})

        load, times = Load(running.job), []
        for index in range(TIMINGS["tabs"]):
            page, elapsed = running.open(site.url(index))
            if page.js("window.scripts") != browser().SCRIPTS:
                raise RuntimeError("A test page loaded without all of its scripts")
            if page.js("!!window.canary") == ("blocking" in browser().CONFIGS[config]):
                raise RuntimeError("Request blocking did not match the configuration")
            page.detach()
            times.append(elapsed)
        sample["load"]["tabs"] = load.stop()
        add("tabs", {"tabs_load_ms": sum(times) / len(times)})
        time.sleep(TIMINGS["tabs_settle"])
        load = Load(running.job)
        used, started = idle_cpu(running, TIMINGS["tabs_idle"], rate)
        memory = running.memory()
        sample["load"]["tabs_idle"] = load.stop()
        sample["notes"] |= {"tabs_processes": memory.pop("processes"), "tabs_processes_started": started}
        memory.pop("browser_commit_mb")
        add("tabs_idle", {"tabs_cpu_ms_s": used} | {f"tabs_{name}": value for name, value in memory.items()})
    size = sum(file.stat().st_size for file in data.rglob("*") if file.is_file())
    sample["metrics"]["profile_mb"] = size / MIB
    sample["phases"]["profile_mb"] = None  # Machine load does not change a file size.
    return sample


def rounded(sample):
    return sample | {"metrics": {name: round(value, 3) for name, value in sample["metrics"].items()}}


def save(path, result):
    temporary = path.with_suffix(".new")
    temporary.write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8", newline="\n")
    temporary.replace(path)


def new_result(args, build):
    timings = {**TIMINGS, "starts_only": args.starts_only}
    return {"schema": report.SCHEMA, "machine": winapi().machine(),
            "settings": {"workload": browser().WORKLOAD, "timings": timings, "configs": args.configs,
                         "build_kind": args.build_kind, "location": winapi().location(args.work)},
            "build": {key: build[key] for key in ("package_sha256", "chrome_dll_sha256")}, "samples": []}


def run(args):
    build = json.loads((args.work / "build.json").read_text(encoding="utf-8"))
    app = args.work / "browser"
    if digest(app / "chrome.dll") != build["chrome_dll_sha256"]:
        raise ValueError("The private runtime changed after prepare")
    result = new_result(args, build)
    if args.output.exists():
        saved = report.read(args.output)
        if any(saved[key] != result[key] for key in ("machine", "settings", "build")):
            raise ValueError("The output file holds results from another machine, location, build or workload")
        result = saved
    number = 1 + max((sample["session"] for sample in result["samples"]), default=0)
    if number == 1:
        for config in args.configs:
            sizes = build["sizes"][config]
            result["samples"].append({"config": config, "session": 1, "round": 0, "order": 0, "metrics": sizes,
                                      "phases": dict.fromkeys(sizes), "load": {}, "notes": {}})
    site, order = browser().Site(), random.Random(number)
    scratch = args.work / "profiles"
    shutil.rmtree(scratch, ignore_errors=True)
    try:
        with hold(args.lock, args.owner, args.lock_wait):
            wait_until_quiet(args.wait)
            rate = winapi().cycles_per_ms()
            for config in args.configs:
                browser().make_profile(app, scratch / f"{config}-template", config, site, args.seed)
            for turn in range(1, args.rounds + 1):
                for place, config in enumerate(order.sample(args.configs, len(args.configs))):
                    browser().select_modules(app, browser().CONFIGS[config])
                    steps = ["evicted", "warm"] + ([] if args.starts_only else ["session"])
                    for step in steps:
                        data = scratch / f"{config}-run"
                        browser().copy_profile(scratch / f"{config}-template", data)
                        sample = (session(app, data, config, site, rate) if step == "session"
                                  else start_only(app, data, config, step))
                        result["samples"].append(rounded({"config": config, "session": number, "round": turn,
                                                          "order": place} | sample))
                        save(args.output, result)
                    reasons = sorted({reason for load in result["samples"][-1]["load"].values()
                                      for reason in report.noisy(load)})
                    print(f"Round {turn}/{args.rounds}, {config}: " + (f"noisy ({', '.join(reasons)})" if reasons else "quiet"),
                          flush=True)
    finally:
        site.close()
        shutil.rmtree(scratch, ignore_errors=True)


def wait_until_quiet(seconds):
    """Wait for a calm five seconds. Samples still record what happens afterwards."""
    deadline = time.perf_counter() + seconds
    while True:
        load = Load()
        time.sleep(5)
        load = load.stop()
        if not report.noisy(load):
            return
        if time.perf_counter() > deadline:
            print("The machine is busy: " + ", ".join(report.noisy(load)) + ". Affected samples will be marked.")
            return


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("prepare", help="unpack a private runtime from an offline package")
    make.add_argument("--package", type=Path, required=True)
    make.add_argument("--work", type=Path, default=WORK)
    test = commands.add_parser("run", help="measure and append to a results file")
    test.add_argument("--work", type=Path, default=WORK)
    test.add_argument("--output", type=Path, required=True)
    test.add_argument("--build-kind", required=True, help="for example component-dcheck or release")
    test.add_argument("--rounds", type=int, default=1)
    test.add_argument("--configs", nargs="+", default=["core", "blocking", "recall", "both"],
                      choices=["core", "blocking", "recall", "both"])
    test.add_argument("--starts-only", action="store_true", help="skip the idle and tab phases")
    test.add_argument("--seed", type=Path, default=SEED, help="built windows_recall example")
    test.add_argument("--wait", type=float, default=0, help="seconds to wait for a quiet machine")
    test.add_argument("--lock", type=Path, action="append", default=[], help="folder to create while measuring")
    test.add_argument("--lock-wait", type=float, default=0, help="seconds to keep trying for the locks")
    test.add_argument("--owner", default="bench", help="text to leave in each lock folder")
    show = commands.add_parser("report", help="print medians and middle halves")
    show.add_argument("result", type=Path)
    versus = commands.add_parser("compare", help="check a candidate against a baseline")
    versus.add_argument("baseline", type=Path)
    versus.add_argument("candidate", type=Path)
    versus.add_argument("--budgets", type=Path, default=BUDGETS)
    for command in (show, versus):
        command.add_argument("--include-noisy", action="store_true", help="provisional: use disturbed samples too")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        if args.command == "prepare":
            prepare(args.package, args.work.resolve())
        elif args.command == "run":
            args.work, args.output = args.work.resolve(), args.output.resolve()
            run(args)
        elif args.command == "report":
            result = report.read(args.result)
            print(report.table(result, not args.include_noisy))
        else:
            baseline, candidate = report.read(args.baseline), report.read(args.candidate)
            problems = report.comparable(baseline, candidate)
            if problems:
                raise ValueError("These results are not comparable. They differ in " + ", ".join(problems) + ".")
            budgets = json.loads(args.budgets.read_text(encoding="utf-8"))
            quiet = not args.include_noisy
            changes, first = report.compare(baseline, candidate, budgets, quiet)
            costs, second = report.feature_costs(candidate, budgets, quiet)
            print(report.comparison_table(changes), report.cost_table(costs), sep="\n\n")
            if args.include_noisy:
                print("\nProvisional. Disturbed samples are included.")
            sys.exit(not (first and second))
    except FileExistsError as error:
        parser.exit(3, f"A lock is taken: {error.filename}\n")
    except (OSError, RuntimeError, ValueError) as error:
        parser.exit(2, f"{error}\n")


if __name__ == "__main__":
    main()
