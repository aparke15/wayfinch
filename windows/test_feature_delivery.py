# SPDX-License-Identifier: MPL-2.0
"""Signed offline delivery, using only synthetic x64 files and disposable keys."""

from datetime import datetime, timedelta, timezone
import errno
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

try:
    import feature_delivery as delivery
except ImportError as exc:
    if exc.name != "cryptography":
        raise
    raise unittest.SkipTest("Needs windows/requirements-release.txt") from exc

import packages
from test_release_package import binary


def notices(kit, folder, *, portable):
    if not portable:
        raise AssertionError("Expected notices for separate portable files")
    folder.mkdir()
    for name in ("wayfinch-license", "release-check", "base-notices", "recall-notices", "blocking-notices"):
        (folder / f"{name}.txt").write_text("Test " + name, encoding="ascii")


def make_kit(kit, build=17):
    (kit / "browser/locales").mkdir(parents=True)
    (kit / "packages").mkdir()
    for name in delivery.static_runtime.FILES | {"1.2.3.4.manifest"}:
        (kit / "browser" / name).write_bytes(binary(f"{name}/{build}".encode()))
    pins = {"base": packages.digest(kit / "browser/wayfinch.dll")}
    sizes = {}
    for name in packages.MODULES:
        item = kit / f"packages/{name}.dll"
        item.write_bytes(binary(f"{name}/{build}".encode()))
        pins[name], sizes[name] = packages.digest(item), item.stat().st_size
    (kit / "catalog.json").write_text(json.dumps(pins), encoding="ascii")
    (kit / "package_hashes.h").write_text("\n".join(packages.package_header(pins, sizes, build)) + "\n", encoding="ascii")
    (kit / "browser/chrome.dll").write_bytes(binary(packages.portable_id(build, pins, sizes).encode()))


class PortableTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        cls.root = Path(scratch.name)
        make_kit(cls.root / "full")
        with patch.object(delivery.distribution_notices, "write_notices", notices):
            cls.trust = delivery.build(cls.root / "full", cls.root / "bundle")

    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=self.root)
        self.addCleanup(scratch.cleanup)
        self.work = Path(scratch.name)
        self.bundle = self.work / "bundle"
        self.output = self.work / "copy"
        shutil.copytree(self.root / "bundle", self.bundle)
        self.repository = self.bundle / "repository"
        self.release = json.loads(self.target("release.json").read_bytes())
        marker = patch.object(packages, "_configure_app_container")
        marker.start()
        self.addCleanup(marker.stop)

    def target(self, name):
        files = list((self.repository / "targets").rglob("*." + name))
        self.assertEqual(len(files), 1)
        return files[0]

    def stage(self, *selected):
        return delivery.stage(self.bundle, self.output, self.trust, selected)

    def test_one_host_four_combinations_and_no_private_keys(self):
        self.assertEqual(packages.digest(self.bundle / "trusted-root.json"), self.trust)
        self.assertEqual(self.release["build"], 17)
        self.assertEqual(len(self.release["modules"]), 2)
        for item in self.release["modules"]:
            entry = item["entry"]
            self.assertEqual(entry["host"], {"min_build": 17, "max_build": 17})
            self.assertEqual(set(entry["privileges"]), delivery.release.module_contract.PRIVILEGES[entry["id"]])
        with zipfile.ZipFile(self.target("core.wfc")) as core:
            self.assertFalse(any("packages/" in name or "wayfinch-modules/" in name for name in core.namelist()))
            for name in packages.MODULES:
                self.assertIn(f"notices/{name}-notices.txt", core.namelist())
        for file in self.bundle.rglob("*"):
            if file.is_file():
                self.assertNotIn(b"PRIVATE KEY", file.read_bytes())
        for index, selection in enumerate([(), ("blocking",), ("recall",), packages.MODULES]):
            self.output = self.work / f"copy{index}"
            transfers = self.stage(*selection)
            self.assertEqual(set(transfers), {"trusted-root.json", "metadata/targets.json", *(
                self.target(name).relative_to(self.repository).as_posix()
                for name in ("core.wfc", "release.json", *(f"{id}.dll" for id in selection)))})
            self.assertEqual({item.stem for item in (self.output / "packages").glob("*")}, set(selection))
            self.assertEqual(packages.digest(self.output / "browser/chrome.dll"),
                             packages.digest(self.root / "full/browser/chrome.dll"))
            self.assertFalse((self.output / "browser/wayfinch-modules").exists())
            self.assertEqual(json.loads((self.output / "catalog.json").read_bytes()),
                             json.loads((self.root / "full/catalog.json").read_bytes()))

    def test_missing_unselected_module_and_altered_unselected_module_do_not_block_core(self):
        self.target("blocking.dll").unlink()
        self.target("recall.dll").write_bytes(b"damaged")
        self.stage()
        self.assertTrue((self.output / "browser/wayfinch.exe").is_file())
        self.assertFalse((self.output / "packages").exists())

    def test_damaged_or_missing_selection_refused_then_retry(self):
        selected = self.target("blocking.dll")
        original = selected.read_bytes()
        for data in [original[:-1], original + b"!", original[:-1] + b"!", None]:
            if data is None:
                selected.unlink()
            else:
                selected.write_bytes(data)
            with self.assertRaises(ValueError):
                self.stage("blocking")
            self.assertFalse(self.output.exists())
        selected.write_bytes(original)
        self.stage("blocking")
        self.assertEqual((self.output / "packages/blocking.dll").read_bytes(), original)

    def test_cross_release_or_changed_metadata_refused(self):
        with self.assertRaisesRegex(ValueError, "trust root"):
            delivery.stage(self.bundle, self.output, "0" * 64)
        for file in [self.bundle / "trusted-root.json", self.repository / "metadata/targets.json",
                     self.target("release.json"), self.target("core.wfc")]:
            original = file.read_bytes()
            file.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
            with self.assertRaises(ValueError):
                self.stage()
            self.assertFalse(self.output.exists())
            file.write_bytes(original)

    def test_expired_metadata_and_unsupplied_choices_refused(self):
        root = (self.bundle / "trusted-root.json").read_bytes()
        with self.assertRaisesRegex(ValueError, "targets-expired"):
            delivery.release.open_portable(delivery.release.reader(self.repository), delivery.IDENTITY,
                                           root, datetime.now(timezone.utc) + timedelta(days=15))
        for choices in [("blocking", "blocking"), ("unknown",), ("../recall",)]:
            with self.assertRaisesRegex(ValueError, "module-invalid"):
                self.stage(*choices)
        self.assertFalse(self.output.exists())

    def test_interrupted_copy_and_disk_full_leave_no_output_or_partial(self):
        original = Path.open
        for failure in [KeyboardInterrupt(), OSError(errno.ENOSPC, "No space")]:
            def interrupt(path, mode="r", *args, **kwargs):
                if path.name == "blocking.dll" and mode == "wb":
                    raise failure
                return original(path, mode, *args, **kwargs)
            with patch.object(Path, "open", interrupt), self.assertRaises(type(failure)):
                self.stage("blocking")
            self.assertEqual(list(self.work.iterdir()), [self.bundle])
        self.stage("blocking")
        self.assertTrue((self.output / "packages/blocking.dll").exists())

    def test_never_replace_or_write_into_inputs(self):
        self.output.mkdir()
        with self.assertRaises(FileExistsError):
            self.stage()
        with self.assertRaisesRegex(ValueError, "outside"):
            delivery.stage(self.bundle, self.bundle / "copy", self.trust)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_manifest_allowlist_and_hashes_checked_at_extraction(self):
        core = self.target("core.wfc")
        with zipfile.ZipFile(core) as archive:
            files = json.loads(archive.read("manifest.json"))["files"]
        names = {item["path"] for item in files}
        for extra in ["packages/blocking.dll", "browser/recall.dll", "notices/../outside.txt",
                      "notices/CON.txt", "notices/program.exe", "browser/other.dll"]:
            with self.assertRaises(ValueError):
                delivery._check_files(names | {extra}, {"base": "unused"})
        self.output.mkdir()
        files[0]["sha256"] = hashlib.sha256(b"wrong").hexdigest()
        with self.assertRaisesRegex(ValueError, "Invalid contents"):
            delivery._extract(core.read_bytes(), files, {}, self.release, self.output)

    def test_descriptions_cannot_expand_or_change_the_host_catalog(self):
        core = self.target("core.wfc")
        with zipfile.ZipFile(core) as archive:
            files = json.loads(archive.read("manifest.json"))["files"]
        for field, changed in [("sha256", "1" * 64), ("privileges", ["page-read"]),
                               ("host", {"min_build": 1, "max_build": 18}), ("size", 1), ("version", "0.2.0")]:
            description = json.loads(self.target("release.json").read_bytes())
            description["modules"][0]["entry"][field] = changed
            # The size is attested by the marker in chrome.dll, so that
            # disagreement is detected in private staging after extraction.
            with tempfile.TemporaryDirectory(dir=self.work) as temp, self.assertRaises(ValueError):
                delivery._extract(core.read_bytes(), files, {}, description, Path(temp))
        self.assertEqual(list(self.work.iterdir()), [self.bundle])

    def test_preview_kit_cannot_silently_become_portable_or_vice_versa(self):
        kit = self.work / "kit"
        make_kit(kit)
        notices(kit, self.work / "notices", portable=True)
        with self.assertRaisesRegex(ValueError, "package_hashes"):
            delivery.pack._plan(kit, self.work / "notices")
        (kit / "browser/chrome.dll").write_bytes(binary(b"other host"))
        with patch.object(delivery.distribution_notices, "write_notices", notices):
            with self.assertRaisesRegex(ValueError, "compiled host"):
                delivery.build(kit, self.output)
            (kit / "package_hashes.h").write_text("#pragma once\n", encoding="ascii")
            with self.assertRaisesRegex(ValueError, "--portable-build"):
                delivery.build(kit, self.output)
        self.assertFalse(self.output.exists())

    def test_size_build_and_notice_limits(self):
        for invalid in [True, 0, -1, 65536, 1.0]:
            with self.assertRaises(ValueError):
                packages.check_portable_build(invalid)
        with self.assertRaises(ValueError):
            packages.portable_entries(17, {"blocking": "x"}, {"blocking": (64 << 20) + 1})
        with zipfile.ZipFile(self.target("core.wfc")) as archive:
            names = {record["path"] for record in json.loads(archive.read("manifest.json"))["files"]}
        with self.assertRaisesRegex(ValueError, "notices"):
            delivery._check_files(names - {"notices/recall-notices.txt"}, {"base": "x", "recall": "x"})


if __name__ == "__main__":
    unittest.main()
