# SPDX-License-Identifier: MPL-2.0
"""Tests of engine.py that need no engine checkout, network or Windows compiler."""

from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import engine


def image(stamp=1, guid=b"\x11" * 16, pdb=b"a.pdb", code=b"code", checksum=0):
    """A minimal x64 PE file with .text, plus a CodeView record in .rdata."""
    data = bytearray(1024)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 60, 64)
    data[64:68] = b"PE\0\0"
    struct.pack_into("<HHIIIHH", data, 68, 0x8664, 2, stamp, 0, 0, 240, 0)
    struct.pack_into("<H", data, 88, 0x20B)
    struct.pack_into("<I", data, 64 + 88, checksum)
    struct.pack_into("<II", data, 64 + 24 + 112 + 8 * 6, 0x2000, 28)
    for at, name, address, raw in ((328, b".text", 0x1000, 512), (368, b".rdata", 0x2000, 768)):
        data[at:at + len(name)] = name
        struct.pack_into("<IIII", data, at + 8, 256, address, 256, raw)
    data[512:512 + len(code)] = code
    record = b"RSDS" + guid + struct.pack("<I", 1) + pdb.ljust(12, b"\0")
    struct.pack_into("<IIHHIIII", data, 768, 0, stamp, 0, 0, 2, len(record), 0x2040, 832)
    data[832:832 + len(record)] = record
    return bytes(data)


def pack(resources, aliases=()):
    """A version 5 data pack. Aliases are (new ID, index of the resource)."""
    at = 12 + 6 * (len(resources) + 1) + 4 * len(aliases)
    head, body = struct.pack("<IIHH", 5, 1, len(resources), len(aliases)), b""
    for key, value in resources.items():
        head += struct.pack("<HI", key, at + len(body))
        body += value
    head += struct.pack("<HI", 0, at + len(body))
    return head + b"".join(struct.pack("<HH", *alias) for alias in aliases) + body


class ExplainTests(unittest.TestCase):
    def test_identical(self):
        self.assertEqual(engine.explain("a.bin", b"1", b"1")[0], "identical")

    def test_build_identity(self):
        new = image(stamp=2, guid=b"\x22" * 16, pdb=b"b.pdb", checksum=9)
        self.assertEqual(engine.explain("a.dll", image(), new)[0], "build identity")

    def test_code_change_is_never_hidden(self):
        kind, detail = engine.explain("a.dll", image(), image(stamp=2, code=b"c0de"))
        self.assertEqual((kind, detail), ("content", "sections .text"))

    def test_pak(self):
        old = pack({1: b"one", 2: b"two"}, [(7, 1)])
        self.assertEqual(engine.pak(old), {1: b"one", 2: b"two", 7: b"two"})
        self.assertEqual(engine.pak(old, include_aliases=False), {1: b"one", 2: b"two"})
        self.assertEqual(engine.pak(pack({})), {})
        kind, detail = engine.explain("a.pak", old, pack({1: b"ONE!", 2: b"two", 3: b"x"}, [(7, 1)]))
        self.assertEqual(kind, "content")
        self.assertEqual(detail, "resources changed [1] (1), added 1, removed 0")

    def test_refuses_bad_offsets_and_aliases_even_in_unrequested_resources(self):
        valid = pack({1: b"one", 2: b"two"})
        invalid = [b"", valid[:12], valid[:-1], valid + b"x", pack({0: b"zero"}),
                   pack({2: b"two", 1: b"one"}), pack({1: b"one"}, [(1, 0)]),
                   pack({1: b"one"}, [(2, 1)]), pack({1: b"one"}, [(2, 0), (2, 0)])]
        for offset, value in [(14, 29), (20, 29), (20, 37), (26, 37)]:
            data = bytearray(valid)
            struct.pack_into("<I", data, offset, value)
            invalid.append(data)
        for data in invalid:
            with self.subTest(data=data), self.assertRaises(ValueError):
                engine.pak(data, include_aliases=False)

    def test_other_files(self):
        self.assertEqual(engine.explain("icudtl.dat", b"1", b"12"), ("content", "1->2 bytes"))

    def test_bad_image(self):
        with self.assertRaises((ValueError, struct.error)):
            engine.explain("a.dll", b"MZ" + bytes(100), image())


class CompareTests(unittest.TestCase):
    def test_package_against_kit(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            package, kit = temp / "Wayfinch.wfu", temp / "kit"
            with zipfile.ZipFile(package, "w") as archive:
                archive.writestr("browser/chrome.dll", image())
                archive.writestr("browser/old.dat", b"1")
                archive.writestr("manifest.json", b"{}")
            (kit / "browser/wayfinch-modules").mkdir(parents=True)
            (kit / "browser/chrome.dll").write_bytes(image(stamp=3))
            (kit / "browser/new.dat").write_bytes(b"1")
            (kit / "browser/wayfinch-modules/recall.dll").write_bytes(b"installed")
            report = engine.compare(package, kit)
            self.assertEqual((report["only_old"], report["only_new"]), (["old.dat"], ["new.dat"]))
            self.assertEqual(report["counts"], {"build identity": 1})

    def test_refuses_a_folder_without_a_browser(self):
        with tempfile.TemporaryDirectory() as temp, self.assertRaises(SystemExit):
            engine.compare(Path(temp), Path(temp))


class SetupTests(unittest.TestCase):
    def test_root(self):
        home = Path("C:/Users/someone") if engine.os.name == "nt" else Path("/home/someone")
        good = Path("D:/engine") if engine.os.name == "nt" else Path("/engine")
        engine.check_root(good, home)
        for bad in (home / "engine", Path("engine"), good / ("x" * 60)):
            with self.subTest(bad), self.assertRaises(SystemExit):
                engine.check_root(bad, home)

    def test_environment_is_private_and_complete(self):
        env = engine.environment(Path("D:/engine"), Path("D:/vs"), {"PATH": "x"})
        self.assertEqual(env["PATH"], "x")
        pairs = {env[f"GIT_CONFIG_KEY_{i}"]: env[f"GIT_CONFIG_VALUE_{i}"]
                 for i in range(int(env["GIT_CONFIG_COUNT"]))}
        self.assertEqual(pairs, engine.GIT)

    def test_arguments_put_the_preset_after_the_generated_file(self):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp) / "out/Wayfinch"
            engine.configure(out)
            self.assertEqual((out / "args.gn").read_text(encoding="utf-8").splitlines(),
                             ['import("//out/Wayfinch/args_generated.gni")', engine.LEAN])

    def test_link_modes_use_separate_outputs_and_keep_the_preview_channel(self):
        for static, config, directory in [(False, "Component", "Wayfinch"),
                                          (True, "Static", "WayfinchStatic")]:
            with (self.subTest(config), tempfile.TemporaryDirectory() as temp,
                  patch.object(engine, "check_root"), patch.object(engine, "check_tools"),
                  patch.object(engine, "check_checkout"), patch.object(engine, "tool", return_value="node"),
                  patch.object(engine, "run") as run,
                  patch.object(engine, "output", return_value="Validated. 0 file(s) would change.")):
                root = Path(temp)
                engine.build(root, root / "vs", root / "kit", 4, static=static)
                before, prepare, build = [call.args[0] for call in run.call_args_list]
                self.assertEqual(before[:-1], build[:len(before) - 1])
                self.assertEqual(before[2:5], [config, "-C", directory])
                self.assertEqual(before[-1], "--prepare_only")
                self.assertEqual(prepare[-2:], ["--kit", root / "kit"])
                self.assertEqual(build[-3:], ["--target=wayfinch", "--ninja", "j:4"])
                self.assertNotIn("Release", build)
                self.assertNotIn("--channel", build)
                for setting in ("--skip_signing", "wayfinch_static_build:true",
                                "dcheck_always_on:false", "enable_updater:false"):
                    self.assertEqual(setting in build, static, setting)
                args = (root / "src/out" / directory / "args.gn").read_text(encoding="utf-8")
                self.assertEqual(args.splitlines(),
                                 [f'import("//out/{directory}/args_generated.gni")', engine.LEAN])

    def test_invalid_job_limit_stops_before_preparing_the_engine(self):
        root = Path("D:/engine") if engine.os.name == "nt" else Path("/engine")
        for jobs in (0, -1):
            with self.subTest(jobs), self.assertRaisesRegex(SystemExit, "--jobs"):
                engine.build(root, root / "vs", root / "kit", jobs, static=True)

    def test_versions(self):
        self.assertEqual(engine.version("v26.15.0"), (26, 15, 0))
        self.assertLess(engine.version("10.33.4"), engine.PNPM)


if __name__ == "__main__":
    unittest.main()
