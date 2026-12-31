# SPDX-License-Identifier: MPL-2.0
"""Synthetic checks for the bundle build. They install nothing and use no real kit or key."""

import base64
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import types
import unittest
from unittest.mock import patch
import zipfile

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

import distribute

SCRATCH = distribute.ROOT / "target" / "dist-build-tools"
APP_MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v2"><security><requestedPrivileges>
    <requestedExecutionLevel level="asInvoker" uiAccess="false" />
  </requestedPrivileges></security></trustInfo>
</assembly>
"""
PROGRAM = """namespace Wayfinch.Setup {
    internal static class Program {
        private static void Main() { System.GC.KeepAlive(ReleaseKey.Modulus); }
    }
}
"""
CHECK = """using System;
using System.Reflection;
using System.Runtime.Versioning;
namespace Wayfinch.Setup.Tests {
    internal static class Check {
        private static int Main() {
            var target = (TargetFrameworkAttribute)Attribute.GetCustomAttribute(
                Assembly.GetExecutingAssembly(), typeof(TargetFrameworkAttribute));
            Console.Write(IntPtr.Size + "|" + target.FrameworkName + "|" + ReleaseKey.Exponent);
            return 0;
        }
    }
}
"""


def number(value):
    return base64.b64encode(value.to_bytes((value.bit_length() + 7) // 8, "big")).decode()


@unittest.skipUnless(os.name == "nt", "The bundle is built on Windows")
class DistributeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.private = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        cls.other = rsa.generate_private_key(public_exponent=65537, key_size=3072)

    def setUp(self):
        SCRATCH.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=SCRATCH)
        self.addCleanup(temp.cleanup)
        # A pretend checkout, so guards can be tested on every kind of folder.
        self.root = Path(temp.name).resolve() / "checkout with spaces"
        self.setup = self.root / "windows" / "setup"
        self.setup.mkdir(parents=True)
        (self.setup / "Program.cs").write_text(PROGRAM, encoding="utf-8")
        (self.setup / "app.manifest").write_text(APP_MANIFEST, encoding="utf-8")
        self.target = self.root / "target"
        self.kit = self.target / "kit"
        (self.kit / "browser").mkdir(parents=True)
        (self.kit / "browser" / "wayfinch.exe").write_bytes(b"synthetic browser")
        (self.kit / "catalog.json").write_text("{}")
        (self.kit / "dev-profile").mkdir()
        (self.kit / "dev-profile" / "History").write_text("private synthetic history")
        self.key = self.target / "keys" / "test.key"
        self.key.parent.mkdir()
        self.key.write_bytes(self.private.private_bytes(
            serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        self.output = self.target / "bundle"
        self.payload = {"browser/wayfinch.exe": b"synthetic browser", "browser/libc++.dll": b"library",
                        "catalog.json": b"{}", "notices/license.txt": b"notice"}
        self.signer = self.private
        self.pinned = self.private
        self.packed_setup = lambda data: data
        self.notice = "notice"
        self.created = []

        for name, value in (("ROOT", self.root), ("SETUP", self.setup),
                            ("MANIFEST", self.setup / "app.manifest")):
            self.patch(patch.object(distribute, name, value))
        self.patch(patch.object(distribute.packages, "KIT", self.target / "wayfinch-kit"))
        self.patch(patch.dict("sys.modules", {
            "release_package": types.SimpleNamespace(
                create_development_key=self.create_key, write_public_key=self.write_public_key,
                write_package=self.write_package),
            "distribution_notices": types.SimpleNamespace(write_notices=self.write_notices)}))

    def patch(self, patcher):
        patcher.start()
        self.addCleanup(patcher.stop)

    def create_key(self, path):
        self.created.append(path)
        path.write_bytes(b"synthetic key")

    def write_public_key(self, key, destination):
        numbers = self.pinned.public_key().public_numbers()
        destination.write_text(
            "namespace Wayfinch.Setup { internal static class ReleaseKey {\n"
            f'internal const string Modulus = "{number(numbers.n)}";\n'
            f'internal const string Exponent = "{number(numbers.e)}";\n}} }}\n', encoding="utf-8")

    def write_notices(self, kit, destination):
        destination.mkdir()
        (destination / "license.txt").write_text(self.notice, encoding="utf-8")

    def write_package(self, kit, notices, key, output, build, version, *, setup=None):
        payload = dict(self.payload)
        if setup is not None:
            data = self.packed_setup(setup.read_bytes())
            if data is not None:
                payload["setup/WayfinchSetup.exe"] = data
        manifest = json.dumps({
            "schema": 1, "product": "Wayfinch.Development", "platform": "windows-x64",
            "build": build, "version": version,
            "files": [{"path": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                      for name, data in sorted(payload.items())]}).encode()
        with zipfile.ZipFile(output, "x") as archive:
            archive.writestr("manifest.json", manifest)
            archive.writestr("manifest.sig", self.signer.sign(manifest, padding.PKCS1v15(), hashes.SHA256()))
            for name, data in payload.items():
                archive.writestr(name, data)

    def build(self, **changes):
        return distribute.build_bundle(**{
            "kit": self.kit, "key": self.key, "build": 7, "version": "0.1.0.7",
            "output": self.output, **changes})

    def refuses(self, message, **changes):
        before = sorted(self.target.iterdir())
        with self.assertRaisesRegex(ValueError, message):
            self.build(**changes)
        self.assertEqual(sorted(self.target.iterdir()), before)

    def test_builds_only_the_named_files(self):
        self.build()
        self.assertEqual({file.name for file in self.output.iterdir()}, {
            "WayfinchSetup.exe", "Wayfinch.wfu", "Start Here.txt",
            "Wayfinch-Windows-x64.zip", "Wayfinch-Windows-x64.zip.sha256"})
        archive_path = self.output / distribute.ZIP_NAME
        with zipfile.ZipFile(archive_path) as archive:
            self.assertEqual(archive.namelist(), ["WayfinchSetup.exe", "Wayfinch.wfu", "Start Here.txt"])
            for entry in archive.infolist():
                self.assertEqual(archive.read(entry), (self.output / entry.filename).read_bytes())
                self.assertEqual((entry.date_time[0], entry.extra, entry.comment), (1980, b"", b""))
        self.assertEqual((self.output / distribute.CHECKSUM_NAME).read_text().split(),
                         [hashlib.sha256(archive_path.read_bytes()).hexdigest(), "*" + distribute.ZIP_NAME])
        key = self.key.read_bytes()
        for file in self.output.iterdir():
            self.assertNotIn(key, file.read_bytes())
            self.assertNotIn(b"synthetic history", file.read_bytes())
        text = (self.output / "Start Here.txt").read_bytes()
        self.assertIn(b"0.1.0.7 for Windows\r\nBuild 7\r\n", text)
        self.assertIn(b"Choose package and select Wayfinch.wfu", text)
        self.assertIn(b"%LOCALAPPDATA%\\Programs\\Wayfinch Development\\WayfinchSetup.exe", text)
        self.assertIn(b"%LOCALAPPDATA%\\Wayfinch\\Development\\User Data", text)
        self.assertEqual([file.name for file in self.target.iterdir() if file.name.startswith(".")], [])

    def test_packages_the_same_setup_that_ships_beside_it(self):
        self.build()
        program = (self.output / "WayfinchSetup.exe").read_bytes()
        with zipfile.ZipFile(self.output / "Wayfinch.wfu") as archive:
            self.assertEqual([name for name in archive.namelist() if name.startswith("setup/")],
                             ["setup/WayfinchSetup.exe"])
            self.assertEqual(archive.read("setup/WayfinchSetup.exe"), program)
            manifest = archive.read("manifest.json")
            signature = archive.read("manifest.sig")
        self.assertIn({"path": "setup/WayfinchSetup.exe", "size": len(program),
                       "sha256": hashlib.sha256(program).hexdigest()}, json.loads(manifest)["files"])
        self.assertEqual(json.loads(manifest)["schema"], 1)
        # The packaged program trusts the key that signed it.
        public = self.private.public_key()
        self.assertIn(number(public.public_numbers().n).encode("utf-16-le"), program)
        public.verify(signature, manifest, padding.PKCS1v15(), hashes.SHA256())

    def test_refuses_a_missing_or_swapped_setup(self):
        for change, message in (
                (lambda data: None, "does not include setup"),
                (lambda data: b"", "invalid size"),
                (lambda data: bytes(distribute.SETUP_LIMIT + 1), "invalid size"),
                (lambda data: data + b"\0", "differs from the compiled program"),
                (lambda data: data[:-1] + bytes([data[-1] ^ 1]), "differs from the compiled program")):
            self.packed_setup = change
            with self.subTest(message):
                self.refuses(message)

    def test_limits_the_size_of_the_compiled_setup(self):
        self.build()
        size = (self.output / "WayfinchSetup.exe").stat().st_size
        with patch.object(distribute, "SETUP_LIMIT", size):
            self.build(output=self.target / "at-limit")
        with patch.object(distribute, "SETUP_LIMIT", size - 1):
            self.refuses("invalid size", output=self.target / "over-limit")

    def test_refuses_setup_changed_during_the_build(self):
        original = self.write_package

        def swap(*arguments, setup, before):
            if before:
                setup.write_bytes(b"another program")
            original(*arguments, setup=setup)
            setup.write_bytes(b"another program")

        helper = distribute.sys.modules["release_package"]
        for before, message in ((True, "differs from the compiled program"), (False, "changed during the build")):
            with self.subTest(before), patch.object(
                    helper, "write_package",
                    lambda *arguments, setup: swap(*arguments, setup=setup, before=before)):
                self.refuses(message)

    def test_refuses_setup_that_pins_another_key(self):
        self.pinned = self.other
        self.refuses("signature does not match")
        self.pinned = self.private
        # A program built without the generated key could not check any update.
        (self.setup / "Program.cs").write_text(PROGRAM.replace("ReleaseKey.Modulus", '"none"'), encoding="utf-8")
        compile_setup = distribute.compile_setup

        def compile_other(output, release_key, **options):
            other = release_key.with_name("Other.cs")
            self.pinned = self.other
            self.write_public_key(self.key, other)
            self.pinned = self.private
            return compile_setup(output, other, **options)

        with patch.object(distribute, "compile_setup", compile_other):
            self.refuses("does not contain the release key")

    def test_setup_is_an_x64_windows_program_without_debug_files(self):
        self.build()
        data = (self.output / "WayfinchSetup.exe").read_bytes()
        header = int.from_bytes(data[0x3c:0x40], "little")
        self.assertEqual(int.from_bytes(data[header + 4:header + 6], "little"), 0x8664)
        self.assertEqual(int.from_bytes(data[header + 24 + 68:header + 24 + 70], "little"), 2)
        self.assertIn(b"requestedExecutionLevel", data)
        self.assertIn("0.1.0.7".encode("utf-16-le"), data)
        self.assertNotIn(b".pdb", data)

    def test_compile_helper_accepts_a_test_program(self):
        work = self.target / "compile"
        work.mkdir()
        public, test = work / "ReleaseKey.cs", work / "Check.cs"
        self.write_public_key(self.key, public)
        test.write_text(CHECK, encoding="utf-8")
        program = distribute.compile_setup(work / "check.exe", public, extra=[test],
                                           main="Wayfinch.Setup.Tests.Check", target="exe")
        result = subprocess.run([str(program)], capture_output=True, check=True, timeout=30)
        self.assertEqual(result.stdout.decode(), "8|.NETFramework,Version=v4.8|AQAB")

    def test_sources_can_declare_their_own_assembly_details(self):
        (self.setup / "Info.cs").write_text('[assembly: System.Reflection.AssemblyTitle("Own")]\n')
        self.build()

    def test_reports_compile_problems_and_cleans_up(self):
        (self.setup / "Broken.cs").write_text("class Broken { int Value => 1; }")
        self.refuses("(?s)did not compile.*Broken.cs")
        (self.setup / "Broken.cs").unlink()
        (self.setup / "ReleaseKey.cs").write_text("")
        self.refuses("generates its own")
        (self.setup / "ReleaseKey.cs").unlink()
        (self.setup / "app.manifest").unlink()
        self.refuses("manifest is missing")

    def test_refuses_unsafe_outputs(self):
        self.refuses("already exists", output=self.kit.parent / "keys")
        self.refuses("separate folders", output=self.kit / "bundle")
        self.refuses("separate folders", output=self.target / "wayfinch-kit" / "bundle")
        for output in (self.root / "bundle", self.root / "windows" / "bundle", self.target,
                       self.target / ".." / "bundle", self.root.parent / "bundle"):
            self.refuses("must be inside", output=output)
        self.refuses("ordinary path", output=self.target / "bundle:stream")

    def test_refuses_a_redirected_output(self):
        outside = self.root / "outside"
        outside.mkdir()
        junction = self.target / "junction"
        subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(junction), str(outside)],
                       check=True, stdout=subprocess.DEVNULL)
        self.addCleanup(lambda: os.path.lexists(junction) and os.rmdir(junction))
        self.refuses("must be inside", output=junction / "bundle")
        self.assertEqual(list(outside.iterdir()), [])

    def test_refuses_a_linked_kit(self):
        junction = self.target / "linked-kit"
        subprocess.run(["cmd", "/d", "/c", "mklink", "/J", str(junction), str(self.kit)],
                       check=True, stdout=subprocess.DEVNULL)
        self.addCleanup(lambda: os.path.lexists(junction) and os.rmdir(junction))
        self.refuses("must not be a link", kit=junction)

    def test_refuses_incomplete_inputs(self):
        self.refuses("kit is missing", kit=self.target / "absent")
        self.refuses("key is missing", key=self.target / "absent.key")
        (self.kit / "browser" / "wayfinch.exe").unlink()
        self.refuses("browser program is missing")

    def test_refuses_keys_in_sources_or_the_kit(self):
        for folder, message in ((self.setup, "must be inside"), (self.kit, "outside the browser kit")):
            key = folder / "test.key"
            shutil.copyfile(self.key, key)
            self.refuses(message, key=key)

    def test_refuses_invalid_releases(self):
        for build in (0, -1, 2**31):
            self.refuses("build must", build=build)
        for version in ("0.1.0", "0.1.0.07", "0.1.0.65536", "0.1.0.7 ", "0.1.0.7\n", "0.1.0.\u0667"):
            self.refuses("version must", version=version)

    def test_refuses_unexpected_package_files(self):
        for name in ("dev-profile/History", "browser/chrome.pdb", "browser/debug.log", "browser/.hidden.dll",
                     "browser/sub/a.dll", "test.key", "../a.dll", "packages/other.dll",
                     "setup/other.exe", "setup/WayfinchSetup.exe.config", "setup/wayfinchsetup2.exe",
                     "setup/sub/WayfinchSetup.exe", "WayfinchSetup.exe", "browser/WayfinchSetup.exe",
                     "setup/ReleaseKey.cs"):
            with self.subTest(name), patch.dict(self.payload, {name: b"extra"}):
                self.refuses("unexpected file")

    def test_refuses_another_spelling_of_the_setup_path(self):
        self.payload["setup/wayfinchsetup.exe"] = b"extra"
        self.refuses("duplicate")
        self.packed_setup = lambda data: None
        self.refuses("unexpected file")

    def test_refuses_a_key_disguised_as_a_payload_file(self):
        self.payload["browser/data.bin"] = self.key.read_bytes()
        self.refuses("contains the signing key")

    def test_refuses_a_package_that_setup_would_reject(self):
        self.signer = self.other
        self.refuses("signature does not match")
        self.signer = self.private
        original = self.write_package
        helper = distribute.sys.modules["release_package"]
        with patch.object(helper, "write_package",
                          lambda kit, notices, key, output, build, version, **options:
                          original(kit, notices, key, output, build - 1, version, **options)):
            self.refuses("different release")

    def test_refuses_local_paths_in_notices_and_setup(self):
        for text in (str(self.root), self.root.as_posix().upper(), str(Path.home())):
            with self.subTest(text):
                self.notice = f"Built in {text}"
                self.refuses("path from this computer")
        self.notice = "notice"
        (self.setup / "Leak.cs").write_text(
            f'internal static class Leak {{ internal const string Value = @"{self.root}"; }}', encoding="utf-8")
        self.refuses("path from this computer")

    def refuses_quietly(self, name):
        """The error names the package file, but never the path it found."""
        before = sorted(self.target.iterdir())
        with self.assertRaises(ValueError) as caught:
            self.build()
        self.assertEqual(str(caught.exception), f"{name} contains a path from this computer")
        self.assertIsNone(caught.exception.__cause__ or caught.exception.__context__)
        self.assertEqual(sorted(self.target.iterdir()), before)

    def test_refuses_the_home_folder_in_any_packaged_file(self):
        home = r"C:\Users\Synthetic Builder"
        leak = home + r"\.cargo\registry\src\lib.rs"
        self.patch(patch.object(distribute.Path, "home", return_value=Path(home)))
        for name in ("browser/wayfinch.exe", "browser/chrome.dll", "browser/wayfinch.dll", "browser/resources.pak",
                     "packages/recall.dll", "catalog.json", "notices/license.txt"):
            with self.subTest(name), patch.dict(self.payload, {name: b"\0data " + leak.encode() + b"\0"}):
                self.refuses_quietly(name)
        self.build()

    def test_refuses_the_checkout_only_in_wayfinch_dlls(self):
        leak = str(self.root / "core" / "src" / "lib.rs").encode()
        for name in ("browser/wayfinch.dll", "browser/Wayfinch.dll", "packages/blocking.dll", "packages/recall.dll"):
            with self.subTest(name), patch.dict(self.payload, {name: leak}):
                self.refuses_quietly(name)
        # Engine build folders are recorded in the notices instead.
        self.payload["browser/chrome.dll"] = leak + rb" D:\engine\src\out\Release"
        self.payload["browser/wayfinch.dll"] = rb"D:\engine\src /rustc/library \wayfinch\core\src\lib.rs"
        self.build()

    def test_reports_a_damaged_file_before_its_paths(self):
        original = self.write_package

        def damage(kit, notices, key, output, *arguments, **options):
            original(kit, notices, key, output, *arguments, **options)
            with zipfile.ZipFile(output) as archive:
                files = {name: archive.read(name) for name in archive.namelist()}
            files["browser/libc++.dll"] = str(Path.home()).encode()
            with zipfile.ZipFile(output, "w") as archive:
                for name, data in files.items():
                    archive.writestr(name, data)

        with patch.object(distribute.sys.modules["release_package"], "write_package", damage):
            self.refuses("does not match its manifest: browser/libc")

    def test_finds_every_spelling_of_a_path(self):
        folder = "C:\\Users\\J\u00f6rg Builder"
        patterns = distribute._path_patterns(Path(folder))
        escaped = folder.replace("\\", "\\\\")
        for text in (folder, escaped, folder.replace("\\", "/"), escaped.replace("\\", "/"),
                     folder.replace("\\", "/", 1)):
            for spelling in (text, text.lower(), text.upper()):
                for encoding in ("utf-8", "utf-16-le"):
                    # An odd offset is normal for UTF-16 inside a binary.
                    data = b"\xff" + spelling.encode(encoding) + b"\\file"
                    with self.subTest(spelling, encoding=encoding):
                        self.assertEqual(distribute._digest_and_scan(io.BytesIO(data), patterns),
                                         (hashlib.sha256(data).hexdigest(), True))
        for text in ("C:\\Users\\Another", "D:" + folder[2:], "C:\\Users", ""):
            with self.subTest(text):
                self.assertFalse(distribute._digest_and_scan(io.BytesIO(text.encode()), patterns)[1])

    def test_finds_paths_across_read_blocks(self):
        folder = "C:\\Users\\Builder"
        patterns = distribute._path_patterns(Path(folder))
        for encoding in ("utf-8", "utf-16-le"):
            leak = folder.replace("\\", "\\\\").encode(encoding)
            # Blocks far smaller than the path, and every split of a larger one.
            for chunk, offsets in ((1, (0, 5)), (7, range(7)), (128, range(128 - len(leak), 129))):
                for offset in offsets:
                    data = bytes(offset) + leak + bytes(200)
                    with self.subTest(encoding, chunk=chunk, offset=offset), \
                            patch.object(distribute, "CHUNK", chunk):
                        self.assertEqual(distribute._digest_and_scan(io.BytesIO(data), patterns),
                                         (hashlib.sha256(data).hexdigest(), True))

    def test_key_command_is_separate_and_never_replaces_a_file(self):
        with contextlib.redirect_stdout(io.StringIO()):
            distribute.main(["key", "--key", str(self.target / "new" / "dev.key")])
        self.assertEqual(self.created, [self.target / "new" / "dev.key"])
        for path in (self.key, self.root / "dev.key", self.root / "dist" / "dev.key", self.kit / "dev.key"):
            with self.subTest(path), self.assertRaises(ValueError):
                distribute.create_key(path)
        with contextlib.redirect_stdout(io.StringIO()):
            distribute.main(["build", "--kit", str(self.kit), "--key", str(self.key), "--build", "7",
                             "--version", "0.1.0.7", "--output", str(self.output)])
        self.assertEqual(len(self.created), 1)

    def test_command_line_reports_errors_and_has_no_install_action(self):
        with self.assertRaisesRegex(SystemExit, "^error: .*already exists"):
            distribute.main(["key", "--key", str(self.key)])
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            distribute.main(["install"])
        with patch.dict("sys.modules", {"release_package": None}), self.assertRaisesRegex(SystemExit, "missing"):
            distribute.main(["key", "--key", str(self.target / "another.key")])


if __name__ == "__main__":
    unittest.main()
