# SPDX-License-Identifier: MPL-2.0
"""Offline staging checks using small binary fixtures and disposable directories."""

from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import engine
import packages
import static_runtime as runtime


def binary(*markers):
    data = bytearray(256)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 60, 64)
    struct.pack_into("<4sH", data, 64, b"PE\0\0", 0x8664)
    struct.pack_into("<H", data, 88, 0x20B)
    for marker in markers:
        data.extend((marker + "\0").encode("utf-16-le"))
    return bytes(data)


class StaticRuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.source = root / engine.STATIC_OUT
        self.destination = root / "kit/browser"
        engine.configure(self.source)
        self.settings = self.source / "args_generated.gni"
        self.valid = "\n".join(f"{key}={value}" for key, value in runtime.SETTINGS.items())
        self.settings.write_text(self.valid, encoding="utf-8")
        self.manifest = "160.1.104.0.manifest"
        expected = runtime.identity_markers()
        (self.source / "locales").mkdir()
        for name in runtime.FILES | {self.manifest}:
            path = self.source / name
            if path.suffix in (".exe", ".dll"):
                path.write_bytes(binary(*expected.get(name, ())))
            else:
                path.write_bytes(b"data")
        (self.source / "chrome.exe").write_bytes((self.source / "wayfinch.exe").read_bytes())

    def test_stages_only_the_reviewed_browser_files(self):
        extras = {"brave.exe", "api.dll", "chrome.dll.pdb", "dbgcore.dll", "dbghelp.dll",
                  "msdia140.dll", "symsrv.dll", "VkICD_mock_icd.dll", "VkLayer_khronos_validation.dll",
                  "blocking.dll", "recall.dll", "locales/test.pak", "unrelated.pak", "test.bin"}
        for name in extras:
            (self.source / name).write_bytes(binary())
        with patch.object(packages, "_configure_app_container") as configure:
            for explicit in (True, False):
                dest = self.destination / str(explicit)
                packages.stage_browser(self.source, dest, static=explicit)
                configure.assert_called_with(dest)
                staged = {file.relative_to(dest).as_posix() for file in dest.rglob("*") if file.is_file()}
                self.assertFalse(staged & extras)
                self.assertEqual(staged, runtime.FILES | {self.manifest})
                self.assertTrue({"chrome.dll", "chrome_elf.dll", "wayfinch.exe", "wayfinch.dll",
                                 "locales/en-US.pak", "resources.pak", "icudtl.dat"} <= staged)

    def test_rejects_modified_or_incomplete_build_modes_before_staging(self):
        for key, value in runtime.SETTINGS.items():
            for change in ("", f"{key}=other", f"{key}={value}\n{key}={value}"):
                with self.subTest(key=key, change=change):
                    self.settings.write_text(self.valid.replace(f"{key}={value}", change), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, key):
                        packages.stage_browser(self.source, self.destination, static=True)
                    self.assertFalse(self.destination.exists())

    def test_automatic_detection_cannot_silently_copy_an_unmarked_static_build(self):
        self.settings.write_text("is_component_build=false\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "static build"):
            packages.stage_browser(self.source, self.destination)
        self.assertFalse(self.destination.exists())

    def test_link_mode_detection_outside_the_default_output_directory(self):
        renamed = self.source.with_name("Renamed")
        self.source.rename(renamed)
        generated = renamed / "args_generated.gni"
        for text, static in [
            ("is_component_build = true\nwayfinch_static_build = false", False),
            ("# is_component_build = false\nis_component_build = true", False),
            ("is_component_build = false", True),
            ("wayfinch_static_build = true", True),
        ]:
            with self.subTest(text=text):
                generated.write_text(text, encoding="utf-8")
                self.assertEqual(runtime.is_static_output(renamed), static)

    def test_refuses_overrides_after_the_generated_arguments(self):
        with (self.source / "args.gn").open("a", encoding="utf-8") as args:
            args.write("is_debug = true\n")
        with self.assertRaisesRegex(ValueError, "args.gn"):
            packages.stage_browser(self.source, self.destination, static=True)
        self.assertFalse(self.destination.exists())

    def test_static_output_needs_the_linked_executable_for_comparison(self):
        original = self.source / "chrome.exe"
        original.unlink()
        with self.assertRaises(FileNotFoundError):
            packages.stage_browser(self.source, self.destination)
        self.assertFalse(self.destination.exists())
        original.write_bytes(binary("different linked executable"))
        with self.assertRaisesRegex(ValueError, "Stale wayfinch.exe"):
            packages.stage_browser(self.source, self.destination)
        self.assertFalse(self.destination.exists())

    def test_each_early_and_late_identity_marker_is_required(self):
        for name, markers in runtime.identity_markers().items():
            path = self.source / name
            for omitted in markers:
                with self.subTest(binary=name, marker=omitted):
                    path.write_bytes(binary(*(m for m in markers if m != omitted)))
                    if name == "wayfinch.exe":
                        (self.source / "chrome.exe").write_bytes(path.read_bytes())
                    with self.assertRaisesRegex(ValueError, "preview identity"):
                        packages.stage_browser(self.source, self.destination, static=True)
                    self.assertFalse(self.destination.exists())
            path.write_bytes(binary(*markers))
            if name == "wayfinch.exe":
                (self.source / "chrome.exe").write_bytes(path.read_bytes())

    def test_wrong_architecture_truncation_and_empty_file(self):
        wrong_cpu = bytearray(binary())
        struct.pack_into("<H", wrong_cpu, 68, 0xAA64)
        for data in (wrong_cpu, binary()[:75], b"dummy", b""):
            with self.subTest(length=len(data)):
                (self.source / "wayfinch.dll").write_bytes(data)
                with self.assertRaisesRegex(ValueError, "wayfinch.dll"):
                    packages.stage_browser(self.source, self.destination, static=True)
                self.assertFalse(self.destination.exists())

    def test_missing_or_ambiguous_release_files(self):
        other = self.source / "160.1.105.0.manifest"
        other.write_bytes(b"other")
        with self.assertRaisesRegex(ValueError, "one browser version"):
            runtime.select(self.source)
        other.unlink()
        locale = self.source / "locales/en-US.pak"
        locale.unlink()
        with self.assertRaises(FileNotFoundError):
            packages.stage_browser(self.source, self.destination, static=True)
        self.assertFalse(self.destination.exists())


if __name__ == "__main__":
    unittest.main()
