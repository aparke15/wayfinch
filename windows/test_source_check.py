# SPDX-License-Identifier: MPL-2.0
"""Source replay uses a disposable local Git repository and synthetic files."""

import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

try:
    import source_check as review
except ImportError as exc:
    if exc.name != "cryptography":
        raise
    raise unittest.SkipTest("Needs windows/requirements-release.txt") from exc


class SourceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.root = self.work / "project"
        self.root.mkdir()
        self.archive = self.work / "source.zip"
        self.source = self.work / "extracted"

    def commit(self, name):
        review.git(self.root, "init", "-q")
        (self.root / name).write_bytes(b"committed")
        review.git(self.root, "add", "--force", "--", name)
        review.git(self.root, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                   "-c", "commit.gpgSign=false", "-c", "core.hooksPath=disabled", "commit", "-qm", "test")

    @unittest.skipUnless(shutil.which("git"), "needs Git to archive a local fixture")
    def test_archive_contains_only_tracked_source_and_the_exact_revision(self):
        self.commit("main.rs")
        (self.root / ".env").write_bytes(b"untracked")
        (self.root / "target").mkdir()
        (self.root / "target/state.db").write_bytes(b"private")
        revision = review.archive_source(self.root, self.archive, self.source)
        with zipfile.ZipFile(self.archive) as snapshot:
            self.assertEqual(snapshot.namelist(), ["main.rs"])
            self.assertEqual(snapshot.comment, revision.encode())
        self.assertEqual((self.source / "main.rs").read_bytes(), b"committed")
        self.assertEqual([path.name for path in self.source.iterdir()], ["main.rs"])
        (self.root / "main.rs").write_bytes(b"modified")
        with self.assertRaisesRegex(ValueError, "tracked changes"):
            review.archive_source(self.root, self.work / "new.zip", self.work / "next")
        self.assertFalse((self.work / "new.zip").exists())

    @unittest.skipUnless(shutil.which("git"), "needs Git to archive a local fixture")
    def test_unexpected_tracked_private_file_stops_before_extraction(self):
        self.commit(".env.local")
        with self.assertRaisesRegex(ValueError, "Unexpected source"):
            review.archive_source(self.root, self.archive, self.source)
        self.assertFalse(self.archive.exists())
        self.assertFalse(self.source.exists())

    def test_a_core_only_comparison_cannot_stand_in_for_all_offered_features(self):
        catalog = self.work / "catalog.json"
        pins = {"base": "a" * 64}
        catalog.write_text(json.dumps(pins), encoding="utf-8")
        self.assertEqual(review.check_selection(self.work, []), pins)
        pins.update(blocking="b" * 64, recall="c" * 64)
        catalog.write_text(json.dumps(pins), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "every feature"):
            review.check_selection(self.work, ["blocking"])
        self.assertEqual(review.check_selection(self.work, ["recall", "blocking"]), pins)

    def test_same_size_changes_and_missing_files_fail_the_comparison(self):
        before, after = self.work / "expected", self.work / "actual"
        before.write_bytes(b"one")
        for value in (None, b"two"):
            if value:
                after.write_bytes(value)
            with self.assertRaisesRegex(ValueError, "catalog"):
                review.same_bytes(before, after, "catalog")
        after.write_bytes(b"one")
        review.same_bytes(before, after, "catalog")

    def test_incomplete_rebuild_never_publishes_a_partial_review(self):
        out = self.work / "src/out/WayfinchStatic"
        out.mkdir(parents=True)
        result = self.work / "review"

        def stage(bundle, output, trust, selected):
            output.mkdir()
            (output / "catalog.json").write_text(json.dumps({"base": "a" * 64}), encoding="utf-8")
            return {"build": 1}, {}

        with (patch.object(review.engine, "check_checkout"),
              patch.object(review.feature_delivery, "verify_and_stage", stage),
              patch.object(review, "archive_source", return_value="a" * 40),
              patch.object(review, "replay", side_effect=ValueError("different trace"))):
            with self.assertRaisesRegex(ValueError, "different trace"):
                review.check(self.root, out, result, "test", [])
            self.assertFalse(result.exists())
            result.mkdir()
            (result / "previous").write_bytes(b"keep")
            with self.assertRaises(FileExistsError):
                review.check(self.root, out, result, "test", [])
            self.assertEqual((result / "previous").read_bytes(), b"keep")


if __name__ == "__main__":
    unittest.main()
