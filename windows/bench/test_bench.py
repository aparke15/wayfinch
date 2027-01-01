# SPDX-License-Identifier: MPL-2.0
"""Check the benchmark's arithmetic and safeguards. No browser is started."""

import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

from bench import __main__ as cli
from bench import report

QUIET = {"other_cpu_pct": 1.0, "disk_mb_s": 1.0, "compilers": 0}
WINDOWS = Path(__file__).resolve().parents[1]


def result(**metrics):
    """Build results from {config: {metric: [values]}}."""
    samples = [{"config": config, "session": 1, "round": turn, "order": 0, "metrics": {metric: value},
                "phases": {metric: "phase"}, "load": {"phase": dict(QUIET)}, "notes": {}}
               for config, group in metrics.items() for metric, found in group.items()
               for turn, value in enumerate(found, 1)]
    return {"schema": 1, "machine": {"processor": "x"}, "build": {}, "samples": samples,
            "settings": {"workload": 1, "timings": {}, "build_kind": "test", "location": {"drive": "system"}, "configs": list(metrics)}}


def budget(**limit):
    return {"regression": {"core": {"warm_ready_ms": limit}}, "feature_cost": {}}


class ReportTests(unittest.TestCase):
    def verdict(self, old, new, **limit):
        rows, passed = report.compare(result(core={"warm_ready_ms": old}), result(core={"warm_ready_ms": new}),
                                      budget(**limit))
        self.assertEqual(passed, rows[0][-1] == "within")
        return rows[0][-1]

    def test_verdicts(self):
        steady = [100, 101, 99, 100, 102, 98]
        self.assertEqual(self.verdict(steady, steady, percent=10), "within")
        self.assertEqual(self.verdict(steady, [value + 40 for value in steady], percent=10), "over")
        self.assertEqual(self.verdict([60, 80, 100, 120, 140], [65, 85, 108, 125, 145], percent=10), "unclear")
        self.assertEqual(self.verdict(steady, [100], percent=10), "too few quiet samples")
        self.assertEqual(self.verdict([100], [100], percent=10), "too few quiet samples")
        self.assertEqual(self.verdict(steady, [], percent=10), "missing")

    def test_larger_allowance_applies(self):
        limit = {"m": {"percent": 10, "amount": 5}}
        self.assertEqual(report.allowance(limit, "m", 20), 5)
        self.assertEqual(report.allowance(limit, "m", 200), 20)

    def test_noisy_samples_are_left_out(self):
        data = result(core={"warm_ready_ms": [1, 2, 3, 4]})
        for sample, change in zip(data["samples"], ({"other_cpu_pct": 50}, {"compilers": 2}, {"disk_mb_s": None})):
            sample["load"]["phase"].update(change)
        self.assertEqual(report.values(data, "core", "warm_ready_ms"), [4])
        self.assertEqual(report.values(data, "core", "warm_ready_ms", False), [1, 2, 3, 4])

    def test_evicted_start_may_read_the_disk(self):
        load = {**QUIET, "disk_mb_s": 900}
        self.assertEqual(report.noisy(load, "evicted_start"), [])
        self.assertEqual(report.noisy(load, "warm_start"), ["disk_mb_s"])

    def test_feature_cost_uses_pairs_from_one_round(self):
        # The machine slows down over time, but the feature always adds ten.
        drift = [100, 150, 200, 250, 300, 350]
        data = result(core={"warm_ready_ms": drift}, both={"warm_ready_ms": [value + 10 for value in drift]})
        data["samples"].pop()  # A missing half drops the pair.
        for allowed, expected in ((12, "within"), (8, "over")):
            rows, _ = report.feature_costs(data, {"feature_cost": {"both": {"warm_ready_ms": {"amount": allowed}}}})
            self.assertEqual((rows[0][2], rows[0][5], rows[0][6]), (10, expected, 5))

    def test_file_sizes_need_one_sample(self):
        for size, expected in ((551, "within"), (553, "over")):
            rows, _ = report.compare(result(core={"download_mb": [550]}), result(core={"download_mb": [size]}),
                                     {"regression": {"core": {"download_mb": {"amount": 2}}}})
            self.assertEqual(rows[0][-1], expected)

    def test_different_conditions_are_refused(self):
        old = result(core={})
        new = copy.deepcopy(old)
        self.assertEqual(report.comparable(old, new), [])
        new["settings"]["build_kind"] = "release"
        new["machine"]["processor"] = "y"
        self.assertEqual(report.comparable(old, new), ["build kind", "processor"])

    def test_another_location_is_refused(self):
        old = result(core={})
        new = copy.deepcopy(old)
        new["settings"]["location"] = {"drive": "other"}
        self.assertEqual(report.comparable(old, new), ["location"])
        # Older results without a location cannot be trusted either, even against each other.
        del new["settings"]["location"]
        for pair in ((old, new), (new, old), (new, new)):
            self.assertIn("does not record", " ".join(report.comparable(*pair)))

    def test_budgets_name_real_measures(self):
        budgets = json.loads(cli.BUDGETS.read_text(encoding="utf-8"))
        self.assertEqual(set(budgets["regression"]), {"core", "blocking", "recall", "both"})
        for section in ("regression", "feature_cost"):
            for group in budgets[section].values():
                self.assertLessEqual(set(group), set(report.METRICS))

    def test_published_results_hold_no_local_details(self):
        for file in Path(__file__).parent.glob("baseline*.json"):
            text = file.read_text(encoding="utf-8")
            report.read(file)
            for private in (os.environ.get("USERNAME"), os.environ.get("COMPUTERNAME"), ":\\\\", ":/"):
                if private:
                    self.assertNotIn(private.lower(), text.lower(), file.name)


class SafeguardTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def test_locks_are_all_or_nothing(self):
        first, second = self.root / "first", self.root / "second"
        second.mkdir()
        with self.assertRaises(FileExistsError):
            with cli.hold([first, second], "test"):
                self.fail("Ran without both locks")
        self.assertFalse(first.exists())
        self.assertTrue(second.exists(), "Another owner's lock must survive")
        with self.assertRaises(FileExistsError):
            with cli.hold([first, second], "test", 0.7):
                self.fail("Ran without both locks")
        self.assertFalse(first.exists())
        second.rmdir()
        with self.assertRaises(KeyError):
            with cli.hold([first, second], "test"):
                self.assertEqual((first / "owner.txt").read_text().strip(), "test")
                raise KeyError
        self.assertEqual(list(self.root.iterdir()), [])

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_package_sizes_cover_each_configuration(self):
        package = self.root / "test.wfu"
        with zipfile.ZipFile(package, "w") as archive:
            for name, size in (("browser/chrome.dll", 4), ("packages/blocking.dll", 2), ("packages/recall.dll", 1)):
                archive.writestr(name, b"x" * size * cli.MIB)
        sizes = cli.package_sizes(package)
        self.assertEqual({config: size["download_mb"] for config, size in sizes.items()},
                         {"core": 4, "blocking": 6, "recall": 5, "both": 7})
        self.assertEqual(sizes["both"]["installed_mb"], 10)

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_location_is_useful_and_holds_no_path(self):
        from bench import winapi
        place = winapi.location(self.root)
        self.assertEqual(set(place), {"drive", "drive_model", "file_system", "in_user_profile"})
        self.assertEqual(place, winapi.location(self.root / "missing" / ".."))
        self.assertEqual(winapi.location(os.environ["SystemRoot"])["drive"], "system")
        self.assertFalse(winapi.location(os.environ["SystemRoot"])["in_user_profile"])
        self.assertTrue(winapi.location(Path.home() / "x")["in_user_profile"])
        self.assertNotIn(str(self.root).lower(), json.dumps(place).lower())
        self.assertFalse(any(mark in str(value) for value in place.values() for mark in ":\\/"))

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_eviction_keeps_contents_and_times(self):
        from bench import winapi
        file = self.root / "data.bin"
        file.write_bytes(b"finch" * 1000)
        os.utime(file, ns=(1_600_000_000_000_000_000,) * 2)
        self.assertTrue(winapi.evict(file))
        self.assertEqual((file.read_bytes(), file.stat().st_mtime_ns), (b"finch" * 1000, 1_600_000_000_000_000_000))
        with file.open("rb"):
            self.assertFalse(winapi.evict(file), "A file in use cannot be released")

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_job_counts_and_ends_children(self):
        from bench import winapi
        job = winapi.Job()
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        job.add(child._handle)
        self.assertIn(child.pid, job.pids())
        self.assertGreater(winapi.memory(child.pid)[0], 0)
        job.close()
        self.assertNotEqual(child.wait(10), None)

    @unittest.skipUnless(os.name == "nt", "Windows only")
    def test_rule_list_fits_the_editor(self):
        from bench import browser
        text = browser.rules()
        self.assertLess(len(text), 128 * 1024)
        self.assertGreater(len(text), 110 * 1024)
        self.assertEqual(text, browser.rules())


if __name__ == "__main__":
    unittest.main()
