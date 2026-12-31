# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the Rust notice inventories. The Cargo cases read real selections."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import notices
import packages


class SelectionTests(unittest.TestCase):
    """Run the real inventory once and check each artifact against the others."""

    @classmethod
    def setUpClass(cls):
        cls.commands = []
        original = notices.run

        def record(*command):
            cls.commands.append(command)
            return original(*command)

        lock = (notices.ROOT / "Cargo.lock").read_bytes()
        with patch.object(notices, "run", record):
            cls.files, reports = notices.collect()
        cls.lock_unchanged = lock == (notices.ROOT / "Cargo.lock").read_bytes()
        cls.reports = {report["artifact"]: report for report in reports}
        cls.crates = {name: {crate["name"]: crate for crate in report["crates"]}
                      for name, report in cls.reports.items()}

    def names(self, artifact, *roles):
        return {crate["name"] for crate in self.reports[artifact]["crates"] if crate["role"] in roles}

    def test_artifacts_match_the_kit_builds(self):
        commands = []
        with tempfile.TemporaryDirectory() as temp, \
                patch.object(packages.subprocess, "run", lambda args, **_: commands.append(args)), \
                patch.object(packages, "digest", lambda _: "0"), \
                patch.object(packages.shutil, "copyfile"), \
                patch.object(packages, "install_file", lambda _, target, __: (
                    target.parent.mkdir(exist_ok=True), target.touch())):
            packages.assemble(Path(temp), packages.MODULES)
        built = set()
        for command in commands:
            self.assertIn("--no-default-features", command)
            self.assertEqual(command[command.index("-p") + 1], "wayfinch-ffi")
            built.add(tuple(command[command.index("--features"):]) if "--features" in command else ())
        self.assertEqual(built, set(notices.ARTIFACTS.values()))

    def test_every_cargo_command_is_offline_locked_and_separate(self):
        cargo = [command for command in self.commands if command[:2] in (("cargo", "tree"), ("cargo", "metadata"))]
        self.assertEqual(len(cargo), 4 * len(notices.ARTIFACTS))
        for command in cargo:
            self.assertIn("--locked", command)
            self.assertIn("--offline", command)
            self.assertIn("--no-default-features", command)
            self.assertIn(notices.TARGET, command)
            self.assertNotIn("--workspace", command)
            self.assertLessEqual(command.count("--features"), 1)
            self.assertLessEqual(len(set(command) & set(packages.MODULES)), 1)
        self.assertTrue(self.lock_unchanged)

    def test_dependencies_stay_with_their_package(self):
        self.assertIn("adblock", self.names("blocking", "runtime"))
        self.assertIn("rusqlite", self.names("recall", "runtime"))
        for artifact in ("base", "recall"):
            self.assertNotIn("adblock", self.crates[artifact])
        for artifact in ("base", "blocking"):
            self.assertFalse({"rusqlite", "libsqlite3-sys", "sqlite3mc-src", "cc"} & self.crates[artifact].keys())

    def test_features_are_not_merged(self):
        self.assertNotIn("default", self.crates["base"]["percent-encoding"]["features"])
        self.assertIn("default", self.crates["recall"]["percent-encoding"]["features"])
        for artifact, crates in self.crates.items():
            expected = [] if artifact == "base" else [artifact]
            self.assertEqual(crates["wayfinch-core"]["features"], expected)
            self.assertEqual("Win32_Security_Cryptography" in crates["windows-sys"]["features"], artifact == "recall")

    def test_build_tools_are_not_listed_as_shipped(self):
        for artifact, crates in self.crates.items():
            shipped = self.names(artifact, "runtime", "native")
            self.assertFalse({"syn", "quote", "proc-macro2", "serde_derive", "cc", "pkg-config", "vcpkg"} & shipped)
            self.assertFalse([name for name in shipped if crates[name]["proc_macro"]])

    def test_sqlite_ships_only_in_recall(self):
        self.assertEqual(self.names("recall", "native"), {"sqlite3mc-src"})
        self.assertFalse(self.names("base", "native") | self.names("blocking", "native"))
        parts = {part["component"]: part for part in self.crates["recall"]["sqlite3mc-src"]["components"]}
        self.assertTrue(parts["SHA-2"]["compiled"])
        self.assertFalse(parts["miniz"]["compiled"])
        report = self.files["recall.md"].decode()
        self.assertIn("Three-clause BSD-style terms", report)
        self.assertNotIn("sqlite3mc-src", self.files["base.md"].decode())

    def test_every_crate_is_covered_by_a_notice_or_gap(self):
        for artifact, report in self.reports.items():
            text = self.files[f"{artifact}.md"].decode()
            for crate in report["crates"]:
                self.assertIn(f"| {crate['name']} | {crate['version']} |", text)
                if crate["source"] == "crates.io":
                    self.assertTrue(crate["checksum"], crate["name"])
                if crate["role"] != "build" and not (
                        (crate["texts"] or crate["texts_supplied"]) and crate["texts_cover_license"]):
                    self.assertTrue(crate["gaps"], crate["name"])
                for gap in crate["gaps"] + crate["notes"]:
                    self.assertIn(gap, text)
            self.assertIn("Rust standard library", text)
            self.assertIn("not a notice file or legal clearance", text)

    def test_settled_points_say_how_they_were_settled(self):
        for artifact, name, words in (("blocking", "flatbuffers", "Apache-2.0 text added"),
                                      ("blocking", "seahash", "MIT text added"),
                                      ("blocking", "regex-syntax", "Unicode-DFS-2016 text included"),
                                      ("blocking", "psl", "Public Suffix List"), ("recall", "psl", "Public Suffix List"),
                                      ("recall", "sqlite3mc-src", "CC0-1.0 text added")):
            with self.subTest(name=name):
                crate = self.crates[artifact][name]
                self.assertIn(words, " ".join(crate["notes"]))
                self.assertTrue(crate["texts_cover_license"])
                self.assertEqual(bool(crate["gaps"]), name == "sqlite3mc-src")

    def test_a_new_version_reopens_a_settled_point(self):
        for name in ("flatbuffers", "seahash", "regex-syntax"):
            with self.subTest(name=name), patch.object(notices, "UPSTREAM", {}), patch.object(notices, "EXTRA_TERMS", {}):
                package = notices.metadata("blocking")[name, self.crates["blocking"][name]["version"]]
                crate = {**notices.inspect(package, {}), "role": "runtime", "features": []}
                self.assertTrue(notices.gaps(crate, True))
                self.assertEqual(notices.notes(crate), [])

    def test_reports_are_repeatable_and_hold_no_local_paths(self):
        tools = json.loads(self.files["base.json"])["toolchain"]
        lock = json.loads(self.files["base.json"])["cargo_lock_sha256"]
        for artifact, report in self.reports.items():
            self.assertEqual(notices.render(report, tools, lock).encode(), self.files[f"{artifact}.md"])
        text = b"\n".join(self.files.values()).decode().lower().replace("\\\\", "/").replace("\\", "/")
        for path in (notices.ROOT, Path.home()):
            self.assertNotIn(path.as_posix().lower(), text)


class ParsingTests(unittest.TestCase):
    def test_tree_lines(self):
        found = notices.parse_tree("a v1.0.0|std,alloc\na v1.0.0|std,alloc (*)\n"
                                   "b v2.0.0+meta (proc-macro)|\nc v0.1.0 (C:\\some folder\\c)|\n")
        self.assertEqual(found, {("a", "1.0.0"): {"std", "alloc"}, ("b", "2.0.0+meta"): set(), ("c", "0.1.0"): set()})
        with self.assertRaises(notices.NoticeError):
            notices.parse_tree("unexpected output")

    def test_declared_expressions(self):
        for expression, texts, expected in (
            ("MIT OR Apache-2.0", {"MIT"}, (True, ["Apache-2.0"])),
            ("MIT/Apache-2.0", {"MIT"}, (True, ["Apache-2.0"])),
            ("(MIT OR Apache-2.0) AND Unicode-3.0", {"MIT"}, (False, ["Apache-2.0", "Unicode-3.0"])),
            ("Zlib OR MIT AND CC0-1.0", {"MIT"}, (False, ["Zlib", "CC0-1.0"])),
            ("Apache-2.0 WITH LLVM-exception", {"Apache-2.0"}, (False, ["Apache-2.0 WITH LLVM-exception"])),
            (None, {"MIT"}, (False, ["unreadable expression"])),
            ("MIT OR", {"MIT"}, (False, ["unreadable expression"])),
        ):
            with self.subTest(expression=expression):
                self.assertEqual(notices.coverage(expression, texts), expected)

    def test_license_wording(self):
        self.assertEqual(notices.identify(b"/* Permission is hereby granted, free of\n * charge, to any person obtaining"
                                          b" a copy of this software */"), ["MIT"])
        self.assertEqual(notices.identify(b"UNICODE LICENSE V3\nPermission is hereby granted, free of charge, to any "
                                          b"person obtaining a copy of data files"), ["Unicode-3.0"])
        self.assertEqual(notices.identify(b"MIT OR Apache-2.0"), [])

    def test_added_texts_are_the_licenses_they_claim_to_be(self):
        for key, items in notices.UPSTREAM.items():
            for license, (file, _) in items.items():
                with self.subTest(key=key, license=license):
                    self.assertIn(license, notices.identify((notices.LICENSES / file).read_bytes()))

    def test_new_native_code_becomes_a_gap(self):
        crate = {"name": "sqlite3mc-src", "version": "999.0.0", "role": "build", "license": "MIT", "links": None,
                 "native_files": ["sqlite3.c"], "source": "crates.io", "features": [], "texts_undeclared": []}
        self.assertIn("Unreviewed native code", notices.gaps(crate, True)[0])
        known = {**crate, "name": "libsqlite3-sys", "version": "0.41.0", "features": ["in_gecko"]}
        self.assertEqual(notices.gaps(known, True), [])
        self.assertTrue(notices.gaps(known, False))
        self.assertTrue(notices.gaps({**known, "features": []}, True))

    def test_changed_sqlite_source_drops_the_review(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp) / notices.SQLITE_FILE
            source.parent.mkdir()
            source.write_text("changed", encoding="utf-8")
            self.assertIsNone(notices.sqlite_parts(Path(temp)))

    def test_local_paths_are_refused(self):
        for text in (r"C:\Users\someone\x", r"C:\\Users\\someone\\x", "c:/users/Someone/x"):
            with self.subTest(text=text), self.assertRaises(notices.NoticeError):
                notices.check_private({"report.md": text.encode()}, [r"C:\Users\someone"])


class OutputTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "phase-notices"
        self.files = {"README.md": b"one\n", "base.md": b"two\n"}

    def contents(self):
        return {path.name: path.read_bytes() for path in self.output.iterdir()}

    def test_an_untouched_report_can_be_replaced(self):
        self.output.mkdir()
        notices.write(self.output, self.files)
        first = self.contents()
        notices.write(self.output, self.files)
        self.assertEqual(self.contents(), first)
        notices.write(self.output, {"README.md": b"new\n"})
        self.assertEqual(self.contents().keys(), {"README.md", notices.MANIFEST})
        self.assertEqual(list(self.root.iterdir()), [self.output])

    def test_user_files_are_never_replaced(self):
        notices.write(self.output, self.files)
        changes = {
            "edited": lambda: (self.output / "base.md").write_bytes(b"my notes"),
            "added": lambda: (self.output / "mine.txt").write_bytes(b"mine"),
            "folder": lambda: (self.output / "mine").mkdir(),
            "removed": lambda: (self.output / "base.md").unlink(),
            "manifest": lambda: (self.output / notices.MANIFEST).write_text("[]"),
        }
        for name, change in changes.items():
            with self.subTest(name=name):
                self.output = self.root / name
                notices.write(self.output, self.files)
                change()
                before = {path.name for path in self.output.iterdir()}
                with self.assertRaises(notices.NoticeError):
                    notices.write(self.output, self.files)
                self.assertEqual({path.name for path in self.output.iterdir()}, before)

    def test_unrelated_folders_and_files_are_refused(self):
        self.output.mkdir()
        (self.output / "mine.txt").write_bytes(b"mine")
        with self.assertRaises(notices.NoticeError):
            notices.write(self.output, self.files)
        self.assertEqual(self.contents(), {"mine.txt": b"mine"})
        file = self.root / "file"
        file.write_bytes(b"mine")
        with self.assertRaises(notices.NoticeError):
            notices.write(file, self.files)
        self.assertEqual(file.read_bytes(), b"mine")

    @unittest.skipUnless(os.name == "nt", "Junctions are a Windows feature")
    def test_a_junction_is_refused(self):
        real = self.root / "real"
        real.mkdir()
        subprocess.run(["cmd", "/c", "mklink", "/J", str(self.output), str(real)], check=True, capture_output=True)
        self.addCleanup(self.output.rmdir)
        with self.assertRaises(notices.NoticeError):
            notices.write(self.output, self.files)
        self.assertEqual(list(real.iterdir()), [])

    def test_a_failed_swap_restores_the_last_report(self):
        notices.write(self.output, self.files)
        before = self.contents()
        rename = Path.rename

        def fail(path, target):
            if path.name == "new":
                raise OSError("locked")
            return rename(path, target)

        with patch.object(Path, "rename", fail), self.assertRaises(OSError):
            notices.write(self.output, {"README.md": b"new\n"})
        self.assertEqual(self.contents(), before)


if __name__ == "__main__":
    unittest.main()
