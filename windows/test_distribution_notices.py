# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the notices that travel with a kit.

Most cases use a tiny made-up kit and need only Python. The last class reads a
real kit and needs the toolchain that built it. Set WAYFINCH_NOTICE_KIT to test
another kit. Without one, that class is skipped.
"""

import contextlib
import copy
import gzip
import io
import json
import os
from pathlib import Path
import struct
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import distribution_notices as dist
import notices

COMMIT = "a" * 40
PAGE = (b"<html><title>Credits</title><span class=\"title\">Example</span><pre>text</pre></html>")
SAMPLE = b"<html><title>Credits</title>This is sample credits page.</html>"
KIT = Path(os.environ.get("WAYFINCH_NOTICE_KIT",
                          notices.ROOT / "target" / "phase-build" / "work-secure" / "kit"))


def pack(page, number=dist.CREDITS_RESOURCE, version=5):
    start = 12 + 6 * 2
    return (struct.pack("<IB3xHH", version, 1, 1, 0) + struct.pack("<HI", number, start)
            + struct.pack("<HI", 0, start + len(page)) + page)


def field(name, value):
    return f"{name}\0\0{value}\0".encode("utf-16-le")


def make_kit(root, optional=(), page=PAGE):
    kit = root / "kit"
    (kit / "browser").mkdir(parents=True)
    pins = {}
    for name in (*optional, "base"):
        data = f"{name} rustc\\{COMMIT}\\library".encode()
        path = kit / notices.DLLS[name]
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(data)
        pins[name] = notices.sha256(data)
    (kit / "catalog.json").write_text(json.dumps(pins), encoding="utf-8")
    browser = kit / "browser"
    (browser / "wayfinch.dll").write_bytes((kit / "wayfinch.dll").read_bytes())
    (browser / "wayfinch.exe").write_bytes(b"MZ")
    (browser / "chrome.dll").write_bytes(b"engine 160.0.1234.5 end")
    (browser / "160.1.2.0.manifest").write_bytes(b"x")
    (browser / "resources.pak").write_bytes(pack(page))
    return kit


def crate(**changes):
    return {"name": "demo", "version": "1.0.0", "license": "MIT", "source": "crates.io", "checksum": None,
            "role": "runtime", "proc_macro": False, "texts": [], "texts_cover_license": False,
            "texts_missing": ["MIT"], "texts_supplied": {}, "notes": [], "attributions": [], "gaps": [], "features": [], **changes}


class Scratch(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)


class KitTests(Scratch):
    def test_reads_only_the_packages_in_the_kit(self):
        for optional in ((), ("recall",), ("blocking", "recall")):
            with self.subTest(optional=optional), tempfile.TemporaryDirectory() as folder:
                self.assertEqual(list(dist.read_kit(make_kit(Path(folder), optional))), ["base", *optional])

    def test_missing_inputs_stop_before_any_output(self):
        for name in ("catalog.json", "wayfinch.dll", "packages/recall.dll", "browser/wayfinch.exe",
                     "browser/chrome.dll", "browser/wayfinch.dll", "browser/resources.pak"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as folder:
                kit = make_kit(Path(folder), ("recall",))
                (kit / name).unlink()
                with self.assertRaisesRegex(dist.NoticeError, Path(name).name):
                    dist.write_notices(kit, Path(folder) / "out")
                self.assertFalse((Path(folder) / "out").exists())

    def test_changed_and_unlisted_libraries_are_refused(self):
        kit = make_kit(self.root, ("recall",))
        (kit / "packages" / "blocking.dll").write_bytes(b"stray")
        with self.assertRaisesRegex(dist.NoticeError, "missing from its catalog: blocking.dll"):
            dist.read_kit(kit)
        (kit / "packages" / "blocking.dll").unlink()
        (kit / "packages" / "recall.dll").write_bytes(b"changed")
        with self.assertRaisesRegex(dist.NoticeError, "does not match"):
            dist.read_kit(kit)

    def test_mismatched_browser_and_bad_catalogs_are_refused(self):
        kit = make_kit(self.root)
        (kit / "browser" / "wayfinch.dll").write_bytes(b"other")
        with self.assertRaisesRegex(dist.NoticeError, "different base builds"):
            dist.read_kit(kit)
        for text in ("{", "[]", "{}", '{"base": "0", "surprise": "0"}'):
            with self.subTest(text=text):
                (kit / "catalog.json").write_text(text, encoding="utf-8")
                with self.assertRaisesRegex(dist.NoticeError, "catalog.json"):
                    dist.read_kit(kit)


class CreditsTests(unittest.TestCase):
    def test_page_is_returned_unchanged(self):
        self.assertEqual(dist.engine_credits(pack(PAGE)), PAGE)

    def test_sample_page_is_not_passed_off_as_credits(self):
        self.assertIsNone(dist.engine_credits(pack(SAMPLE)))

    def test_compressed_length_is_checked(self):
        header = b"\x1e\x9b" + len(PAGE).to_bytes(6, "little")
        with patch.object(dist, "unbrotli", return_value=PAGE):
            self.assertEqual(dist.engine_credits(pack(header + b"data")), PAGE)
        with patch.object(dist, "unbrotli", return_value=PAGE[:-1]):
            with self.assertRaisesRegex(dist.NoticeError, "length"):
                dist.engine_credits(pack(header + b"data"))

    def test_moved_or_damaged_resources_are_refused(self):
        for data in (pack(PAGE, number=1), pack(PAGE, version=4), pack(b"another page"), pack(PAGE)[:-9], b"short"):
            with self.subTest(data=data[:16]), self.assertRaises(dist.NoticeError):
                dist.engine_credits(data)

    def test_gzip_credits_and_corrupt_or_oversized_streams(self):
        zipped = gzip.compress(PAGE)
        self.assertEqual(dist.engine_credits(pack(zipped)), PAGE)
        for entry in (zipped[:-1], zipped + b"hidden", b"\x1f\x8bwrong", b"\x1e\x9b",
                      b"\x1e\x9b" + (dist.MAX_RESOURCE + 1).to_bytes(6, "little") + b"x"):
            with self.subTest(entry=entry[:8]), self.assertRaises(dist.NoticeError):
                dist.unpack_resource(entry)
        with patch.object(dist, "MAX_RESOURCE", len(PAGE) - 1), self.assertRaises(dist.NoticeError):
            dist.unpack_resource(zipped)

    def test_brotli_decoder_checks_stream_and_declared_length(self):
        try:
            import brotli
        except ImportError:
            self.skipTest("no Python brotli library")
        header = b"\x1e\x9b" + len(PAGE).to_bytes(6, "little")
        encoded = brotli.compress(PAGE)
        self.assertEqual(dist.engine_credits(pack(header + encoded)), PAGE)
        for value in (encoded[:-1], encoded + b"extra", brotli.compress(PAGE + b"x")):
            with self.subTest(size=len(value)), self.assertRaises(dist.NoticeError):
                dist.unpack_resource(header + value)


class BinaryTests(Scratch):
    report = {"dll": "packages/recall.dll", "crates": [crate()]}

    def test_compiler_and_crates_must_match(self):
        path = b"index.crates.io-0123abcd\\demo-1.0.0\\src rustc/" + COMMIT.encode()
        self.assertNotIn("OPEN", " ".join(dist.check_binary(self.report, path, COMMIT, None)))
        with self.assertRaisesRegex(dist.NoticeError, "different Rust toolchain"):
            dist.check_binary(self.report, path, "b" * 40, None)
        with self.assertRaisesRegex(dist.NoticeError, "demo-2.0.0"):
            dist.check_binary(self.report, path.replace(b"1.0.0", b"2.0.0"), COMMIT, None)

    def test_missing_compiler_name_stays_open(self):
        self.assertTrue(dist.check_binary(self.report, b"", COMMIT, None)[0].startswith("OPEN"))

    def test_remapped_crate_paths_still_check_the_inventory(self):
        for path in (b"/crates/demo-1.0.0/src", b"/crates\\demo-1.0.0\\src"):
            evidence = dist.check_binary(self.report, path, COMMIT, None)
            self.assertIn("1 crate", evidence[1])
            with self.assertRaisesRegex(dist.NoticeError, "demo-2.0.0"):
                dist.check_binary(self.report, path.replace(b"1.0.0", b"2.0.0"), COMMIT, None)

    def test_sqlite_must_come_from_the_quoted_source(self):
        source = b"2026-01-02 03:04:05 " + b"c" * 64
        dist.check_binary(self.report, b"x" + source, COMMIT, b"before " + source)
        for data in (b"", source.replace(b"c", b"d")):
            with self.subTest(data=data[:4]), self.assertRaisesRegex(dist.NoticeError, "SQLite source"):
                dist.check_binary(self.report, data, COMMIT, source)

    def test_runtime_facts_come_from_the_files(self):
        kit = make_kit(self.root)
        browser = kit / "browser"
        (browser / "vcruntime140.dll").write_bytes(
            field("CompanyName", "Microsoft Corporation") + field("FileVersion", "14.1"))
        (browser / "dxcompiler.dll").write_bytes(field("CompanyName", "Microsoft(r) Corporation"))
        (browser / "VkICD_mock_icd.dll").write_bytes(b"C:\\Users\\somebody\\project")
        (browser / "ffmpeg.dll").write_bytes(b"h264\0 D:/work/src/third_party/ffmpeg")
        found = dist.scan_runtime(kit)
        self.assertEqual([item[:2] for item in found["microsoft"]], [("vcruntime140.dll", "14.1")])
        self.assertCountEqual(found["paths"], ["browser/VkICD_mock_icd.dll", "browser/ffmpeg.dll"])
        self.assertEqual((found["vulkan"], found["codecs"], found["engine"]),
                         (["VkICD_mock_icd.dll"], ["h264"], ["160.0.1234.5"]))
        text = dist.release_check({"base": b""}, {"base": []}, PAGE, found)
        self.assertIn("VkICD_mock_icd.dll", text)
        self.assertNotIn("somebody", text)

    def test_windows_paths_in_binary_and_wide_text_are_distinct_from_urls(self):
        for encoding in ("utf-8", "utf-16-le"):
            for value in (r"F:\Users\someone\cache", r"D:\\work\\src\\brave\\ui", "c:/src/chrome/file.cc",
                          "z:/a folder/\u00e9/src/out/Test", "file:///c:/Users/private/data"):
                with self.subTest(value=value, encoding=encoding):
                    self.assertTrue(dist.has_build_path(b"\0" + value.encode(encoding)))
            for value in ("https://project/src/third_party/ipcz", "http://users/test/code", "/src/brave/ui",
                          "C:/Windows/System32", "C:/Users", "C:/work/src/other", "C:/work/src/contentment/"):
                with self.subTest(value=value, encoding=encoding):
                    self.assertFalse(dist.has_build_path(b"\0" + value.encode(encoding)))

    def test_resource_scan_finds_compressed_paths_without_reprinting_them(self):
        kit = make_kit(self.root)
        value = b"C:\\Users\\someone\\project"
        (kit / "browser/font.pak").write_bytes(pack(gzip.compress(value), number=7))
        header = b"\x1e\x9b" + len(value).to_bytes(6, "little")
        (kit / "browser/content.pak").write_bytes(pack(header + b"data", number=8))
        (kit / "browser/native.dll").write_bytes("D:/work/src/chrome/browser".encode("utf-16-le"))
        with patch.object(dist, "unbrotli", return_value=value):
            found = dist.scan_runtime(kit)
        self.assertEqual(found["resources"], {"raw": 1, "gzip": 1, "Brotli": 1})
        self.assertCountEqual(found["paths"], ["browser/content.pak (resource 8, Brotli)",
                                               "browser/font.pak (resource 7, gzip)", "browser/native.dll"])
        report = dist.release_check({"base": b""}, {"base": []}, PAGE, found)
        self.assertIn("resource 7", report)
        self.assertNotIn("someone", report)
        self.assertNotIn("D:/work", report)

    def test_incomplete_scans_do_not_generate_a_clean_report(self):
        kit = make_kit(self.root)
        for data in (b"", b"x", pack(PAGE)[:-1], pack(b"\x1f\x8btruncated")):
            (kit / "browser/broken.pak").write_bytes(data)
            with self.subTest(data=data[:10]), self.assertRaisesRegex(dist.NoticeError, "broken.pak"):
                dist.scan_runtime(kit)
        (kit / "browser/broken.pak").write_bytes(pack(gzip.compress(b"x" * 2000)))
        with patch.object(dist, "MAX_PACK", 1000), self.assertRaisesRegex(dist.NoticeError, "scan limit"):
            dist.scan_runtime(kit)

    def test_signature_data_is_detected_without_claiming_validity(self):
        data = bytearray(512)
        struct.pack_into("<I", data, 60, 64)
        data[64:68] = b"PE\0\0"
        struct.pack_into("<H", data, 88, 0x20B)
        self.assertIs(dist.has_signature(bytes(data)), False)
        struct.pack_into("<II", data, 88 + 112 + 32, 400, 8)
        self.assertIs(dist.has_signature(bytes(data)), True)
        self.assertIsNone(dist.has_signature(b"MZ"))


class CrateTests(Scratch):
    def archive(self, content):
        folder = self.root / "registry" / "src" / "index" / "demo-1.0.0"
        folder.mkdir(parents=True)
        (folder / "LICENSE").write_bytes(b"terms")
        path = self.root / "registry" / "cache" / "index" / "demo-1.0.0.crate"
        path.parent.mkdir(parents=True)
        with tarfile.open(path, "w:gz") as bundle:
            entry = tarfile.TarInfo("demo-1.0.0/LICENSE")
            entry.size = len(content)
            bundle.addfile(entry, io.BytesIO(content))
        return folder, path

    def test_quoted_files_must_match_the_pinned_archive(self):
        folder, path = self.archive(b"terms")
        item = crate(checksum=notices.sha256(path.read_bytes()), texts=[{"file": "LICENSE"}])
        self.assertTrue(dist.verify_crate(item, folder))
        (folder / "LICENSE").write_bytes(b"edited")
        with self.assertRaisesRegex(dist.NoticeError, "differs"):
            dist.verify_crate(item, folder)
        with self.assertRaisesRegex(dist.NoticeError, "Cargo.lock"):
            dist.verify_crate({**item, "checksum": "0"}, folder)
        path.unlink()
        self.assertFalse(dist.verify_crate(item, folder))

    def test_missing_text_prefers_a_neutral_copy(self):
        texts, folder = dist.Texts(), self.root
        shared = {"MIT": 7}
        self.assertIn("another crate: see [7]", "".join(dist.standard_texts(crate(), texts, shared, folder, set())))
        self.assertIn("engine-credits.html", "".join(dist.standard_texts(crate(), texts, {}, folder, {"MIT"})))
        self.assertIn("OPEN", "".join(dist.standard_texts(crate(), texts, {}, folder, set())))
        (folder / "MIT.txt").write_text("standard words", encoding="utf-8")
        self.assertIn("Standard MIT text: see [1]",
                      "".join(dist.standard_texts(crate(), texts, shared, folder, set())))
        self.assertIn("standard words", texts.entries)
        self.assertEqual([*dist.standard_texts(crate(texts_cover_license=True), texts, shared, folder, set())], [])

    def test_identical_texts_are_printed_once(self):
        texts = dist.Texts()
        self.assertEqual([texts.add("same", "a"), texts.add("other", "b"), texts.add("same", "c")], [1, 2, 1])
        self.assertIn("From: a; c", "\n".join(texts.render()))


class EngineTests(Scratch):
    record = {"base.dll": ("//base:base", "Chromium", ["Known", dist.RUST_LIBRARY]),
              "chrome.dll": ("//chrome:chrome_dll", "Brave, Chromium", ["Known", "regex"])}

    def test_every_file_gets_a_row_and_unknown_ones_a_gap(self):
        names = ["browser/base.dll", "browser/chrome.dll", "browser/msdia140.dll", "browser/new.dll",
                 "browser/wayfinch.dll", "packages/recall.dll"]
        rows, gaps = dist.map_files(names, {"Known"}, self.record)
        self.assertEqual([row[0] for row in rows], names)
        notice = {row[0].split("/")[1]: row[3] for row in rows}
        self.assertEqual(notice["chrome.dll"], "engine-additions.txt, engine-credits.html")
        self.assertIn("OPEN: " + dist.RUST_LIBRARY, notice["base.dll"])
        self.assertIn("OPEN", notice["msdia140.dll"])
        self.assertIn("OPEN", notice["new.dll"])
        self.assertIn("recall-notices.txt", notice["recall.dll"])
        self.assertIn("base-notices.txt", notice["wayfinch.dll"])
        self.assertEqual(len(gaps), 2)
        self.assertIn("new.dll", gaps[0])

    def test_a_project_without_a_credit_or_notice_is_a_gap(self):
        _, gaps = dist.map_files(["browser/chrome.dll"], set(), self.record)
        self.assertEqual(gaps, ["Known is in chrome.dll but has no entry in the engine credits or added notice."])
        # An added notice counts only for the file it was written for.
        _, gaps = dist.map_files(["browser/other.dll"], set(), {"other.dll": ("//o:o", "", ["regex"])})
        self.assertIn("regex is in other.dll", gaps[0])

    def test_vulkan_notices_follow_the_files(self):
        text = dist.engine_notices(["browser/VkLayer_khronos_validation.dll"], "1.2.3.4")
        for words in ("Gregory Popovitch", "2017-2024 Advanced Micro Devices", "Yann Collet", "Boost Software License",
                      "Apache License", dist.STATUS):
            self.assertIn(words, text)
        self.assertNotIn("Vulkan Validation", dist.engine_notices(["browser/chrome.dll"], "1.2.3.4"))

    def test_shipped_font_copyrights_are_printed(self):
        text = dist.engine_notices(["browser/resources.pak"], "1.2.3.4")
        for name in ("Inter", "Manrope", "Poppins"):
            self.assertRegex(text, rf"{name}: Copyright 20\d\d The {name} Project Authors")

    def test_every_license_file_is_used(self):
        used = {name for *_, names in dist.ENGINE_EXTRAS for name in names} | {"libsodium.txt"}
        used |= {file for items in notices.UPSTREAM.values() for file, _ in items.values()}
        self.assertEqual(used, {path.name for path in notices.LICENSES.iterdir()})

    def test_record_is_complete_and_matches_the_added_notices(self):
        version, record = dist.engine_record()
        self.assertRegex(version, r"^\d+\.0\.\d+\.\d+$")
        for name, (target, origins, projects) in record.items():
            self.assertTrue(target and (origins or projects) or name in dist.MICROSOFT, name)
            self.assertFalse([item for item in projects if item.startswith("unnamed")], name)
        for project, files, _, _ in dist.ENGINE_EXTRAS:
            for file in files:
                self.assertIn(file.removeprefix("browser/"), record, project)

    def test_optimized_map_accounts_for_static_links_and_keeps_component_map(self):
        version, record = dist.engine_record(dist.STATIC_ENGINE_FILES)
        self.assertEqual(version, dist.engine_record()[0])
        runtime = set(dist.static_runtime.FILES)
        self.assertEqual(runtime - set(record), {"wayfinch.dll", "vcruntime140.dll", "vcruntime140_1.dll"})
        self.assertEqual(len([name for name in record if dist.static_runtime.MANIFEST.fullmatch(name)]), 1)
        for name, (target, origins, projects) in record.items():
            self.assertTrue(target and (origins or projects) or name in dist.MICROSOFT, name)
            self.assertFalse(any(project.startswith("unnamed") for project in projects), name)
        names = [f"browser/{name}" for name in runtime] + ["packages/blocking.dll"]
        self.assertTrue(dist.static_layout(names))
        self.assertFalse(dist.static_layout(names + ["browser/base.dll"]))
        self.assertIn("Wayfinch", record["chrome.dll"][1])
        self.assertTrue({"ffmpeg", "OpenH264", "Dawn"} <= set(record["chrome.dll"][2]))
        self.assertNotIn("ffmpeg", dist.engine_record()[1]["chrome.dll"][2])
        additions = dist.engine_notices(names, version)
        self.assertIn("RenderDoc API header 1.40\n    In: browser/chrome.dll", additions)
        self.assertNotIn("dawn_native.dll", additions)
        rows, _ = dist.map_files(names, set(), record)
        chrome = next(row for row in rows if row[0] == "browser/chrome.dll")
        self.assertIn("wayfinch-license.txt", chrome[3])

    def test_unlisted_microsoft_files_stay_open(self):
        runtime = {"paths": [], "microsoft": [("ucrtbased.dll", "1", "0"), ("dbghelp.dll", "1", "0")], "vulkan": [],
                   "codecs": [], "ffmpeg": False, "engine": [], "signed": True, "company": "", "files": 1}
        text = " ".join(dist.release_check({"base": b""}, {"base": []}, PAGE, runtime).split())
        self.assertRegex(text, r"ucrtbased\.dll, version 1, SHA-256 0\. OPEN")
        self.assertIn("Debugging Tools for Windows", text)


class OutputTests(Scratch):
    def test_portable_notices_describe_selected_files_and_do_not_claim_setup(self):
        runtime = {"paths": [], "microsoft": [], "vulkan": [], "codecs": [], "ffmpeg": False,
                   "engine": [], "signed": False, "company": "", "files": 3, "portable": True}
        libraries = {"base": b"base", "blocking": b"rules"}
        overview = dist.overview(libraries, PAGE, runtime, {"rustc": "test"}, "lock", [])
        self.assertIn("Optional packages offered separately: blocking", overview)
        self.assertIn("Only the feature files you selected", overview)
        review = dist.release_check(libraries, {name: [] for name in libraries}, PAGE, runtime)
        self.assertIn("temporary test keys", review)
        self.assertNotIn("Setup", review)
        inventory = dist.file_inventory([], "1.2.3.4", {}, portable=True)
        self.assertIn("portable core", inventory)
        self.assertNotIn("Setup", inventory)
        self.assertIn("WayfinchSetup.exe", dist.file_inventory([], "1.2.3.4", {}))

    def test_destination_must_be_new_or_empty(self):
        out = self.root / "out"
        with patch.object(dist, "collect", return_value={"readme.txt": b"text"}) as collect:
            dist.write_notices(self.root, out)
            self.assertEqual((out / "readme.txt").read_bytes(), b"text")
            with self.assertRaisesRegex(dist.NoticeError, "empty"):
                dist.write_notices(self.root, out)
            self.assertEqual(collect.call_count, 1)
            (self.root / "ready").mkdir()
            dist.write_notices(self.root, self.root / "ready")

    def test_nested_or_unusual_names_are_refused(self):
        for name in ("a/b.txt", "..\\a.txt", "a.exe", "caf\u00e9.txt", "a b.txt"):
            with self.subTest(name=name), patch.object(dist, "collect", return_value={name: b""}):
                with self.assertRaisesRegex(dist.NoticeError, "Unsafe"):
                    dist.write_notices(self.root, self.root / "out")
                self.assertFalse((self.root / "out").exists())

    def test_no_result_ever_claims_clearance(self):
        runtime = {"paths": [], "microsoft": [], "vulkan": [], "codecs": [], "ffmpeg": False, "engine": [],
                   "signed": True, "company": "", "files": 1}
        for credits in (PAGE, None):
            text = dist.release_check({"base": b""}, {"base": []}, credits, runtime)
            self.assertIn(dist.STATUS, text)
            self.assertIn("exact source", text)
        self.assertIn("sample credits page", text)

    def test_command_reports_a_plain_error(self):
        with patch("sys.argv", ["distribution_notices.py", str(self.root / "none"), str(self.root / "out")]):
            with self.assertRaisesRegex(SystemExit, "Missing catalog.json"), contextlib.redirect_stdout(io.StringIO()):
                dist.main()


@unittest.skipUnless((KIT / "catalog.json").is_file(), "no built kit to read")
class RealKitTests(unittest.TestCase):
    """Describe a real kit once, then a base-only view of the same files."""

    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        out = Path(temporary.name) / "notices"
        cls.scan = dist.scan_runtime(KIT)
        with patch.object(dist, "scan_runtime", return_value=copy.deepcopy(cls.scan)):
            dist.write_notices(KIT, out)
            read_kit = dist.read_kit
            with patch.object(dist, "read_kit", lambda kit: {"base": read_kit(kit)["base"]}):
                cls.base_only = dist.collect(KIT)
        cls.files = {path.name: path.read_bytes() for path in out.iterdir()}
        cls.pins = json.loads((KIT / "catalog.json").read_text(encoding="utf-8"))

    def text(self, name):
        return self.files[name].decode("utf-8")

    def test_files_follow_the_kit(self):
        self.assertEqual({name for name in self.files if name.endswith("-notices.txt")},
                         {f"{name}-notices.txt" for name in self.pins})
        self.assertEqual([name for name in self.base_only if name.endswith("-notices.txt")], ["base-notices.txt"])
        for name in self.files:
            self.assertRegex(name, dist.SAFE_NAME)
        for name, pin in self.pins.items():
            self.assertIn(pin, self.text(f"{name}-notices.txt"))
            self.assertIn(pin, self.text("readme.txt"))
        base = self.base_only["readme.txt"].decode()
        self.assertIn("Optional packages in this kit: none", base)
        self.assertNotIn("recall", base)

    def test_every_kit_file_is_mapped(self):
        listed = set(dist.re.findall(r"^(\S+)\n    SHA-256 [0-9a-f]{64}$", self.text("file-inventory.txt"), dist.re.M))
        files = {path.relative_to(KIT).as_posix() for folder in ("browser", "packages")
                 for path in (KIT / folder).rglob("*") if path.is_file()}
        self.assertEqual(listed, files)
        self.assertNotIn("UNKNOWN", self.text("file-inventory.txt"))
        self.assertNotIn("No recorded source", self.text("release-check.txt"))

    def test_packages_do_not_share_crates_by_accident(self):
        self.assertNotIn("\nadblock ", self.text("base-notices.txt"))
        self.assertNotIn("SQLite3 Multiple Ciphers", self.text("base-notices.txt"))
        if "blocking" in self.pins:
            self.assertIn("\nadblock ", self.text("blocking-notices.txt"))
        if "recall" in self.pins:
            recall = self.text("recall-notices.txt")
            self.assertNotIn("\nadblock ", recall)
            self.assertIn("Copyright (C) 2005, 2007 Olivier Gay", recall)
            self.assertIn("chacha-merged.c version 20080118", recall)
            self.assertIn("Frank Denis <j at pureftpd dot org>", recall)
            self.assertIn("CC0 1.0 Universal", recall)
            self.assertNotIn("miniz (line", recall)

    def test_every_numbered_text_exists(self):
        for name in self.pins:
            text = self.text(f"{name}-notices.txt")
            used = {int(number) for line in text.splitlines() if line.startswith("    Texts: [")
                    for number in dist.re.findall(r"\[(\d+)\]", line)}
            printed = {int(number) for number in dist.re.findall(r"^-{88}\n\[(\d+)\]$", text, dist.re.M)}
            self.assertTrue(used and used <= printed)

    def test_status_and_privacy(self):
        for name in ("readme.txt", "release-check.txt", *(f"{name}-notices.txt" for name in self.pins)):
            self.assertIn(dist.STATUS, self.text(name))
        for name, data in self.files.items():
            text = data.decode("utf-8").replace("\\", "/").lower()
            for path in (notices.ROOT, Path.home(), KIT):
                self.assertNotIn(path.as_posix().lower(), text, name)


if __name__ == "__main__":
    unittest.main()
