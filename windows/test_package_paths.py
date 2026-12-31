# SPDX-License-Identifier: MPL-2.0
"""Offline checks that kit builds hide local paths and keep the caller's Rust flags."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import packages

ENCODED = "CARGO_ENCODED_RUSTFLAGS"


@unittest.skipUnless(os.name == "nt", "The kit builds on Windows only")
class RustFlagTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.home = self.base / "some user"
        self.root = self.base / "checkout"
        for folder in (self.home, self.root):
            folder.mkdir()
        clean = {name: value for name, value in os.environ.items()
                 if "RUSTFLAGS" not in name and name not in ("CARGO_HOME", "RUSTUP_HOME", "CARGO_INCREMENTAL")}
        for mock in (patch.dict(os.environ, clean, clear=True),
                     patch.object(packages.Path, "home", lambda: self.home),
                     patch.object(packages, "ROOT", self.root)):
            mock.start()
            self.addCleanup(mock.stop)

    def remap(self, path):
        """Apply the flags like rustc: the last matching prefix wins."""
        result = str(path)
        for flag in packages.rust_flags():
            if flag.startswith("--remap-path-prefix="):
                source, name = flag.split("=", 1)[1].rsplit("=", 1)
                if path.is_relative_to(source):
                    result = "/".join([name, *path.relative_to(source).parts])
        return result

    def write_config(self, folder, text, name="config.toml"):
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(text, encoding="utf-8")

    def test_default_directories(self):
        for path, expected in ((self.home / "x.rs", "/home/x.rs"),
                               (self.home / ".cargo/registry/x.rs", "/cargo/registry/x.rs"),
                               (self.home / ".rustup/toolchains/x.rs", "/rustup/toolchains/x.rs"),
                               (self.root / "core/src/lib.rs", "/wayfinch/core/src/lib.rs"),
                               (self.root / "target/release/x.rs", "/build/release/x.rs")):
            self.assertEqual(self.remap(path), expected)
        self.assertEqual(packages.rust_flags()[-1], "-Clink-arg=/Brepro")

    def test_custom_and_nested_directories(self):
        # Whichever directory contains the other, the most specific name wins.
        os.environ["CARGO_HOME"] = "target/cargo home"
        os.environ["RUSTUP_HOME"] = str(self.base / "tools=1")
        self.assertEqual(self.remap(self.root / "target/cargo home/x.rs"), "/cargo/x.rs")
        self.assertEqual(self.remap(self.root / "target/x.rs"), "/build/x.rs")
        self.assertEqual(self.remap(self.base / "tools=1/x.rs"), "/rustup/x.rs")
        with patch.object(packages, "ROOT", self.home / "checkout"):
            self.assertEqual(self.remap(self.home / "checkout/x.rs"), "/wayfinch/x.rs")

    def test_registry_mapping_preserves_the_versioned_crate_name(self):
        index = self.home / ".cargo/registry/src/index.crates.io-0123abcd"
        index.mkdir(parents=True)
        self.assertEqual(self.remap(index / "demo-1.0.0/src/lib.rs"), "/crates/demo-1.0.0/src/lib.rs")

    def test_environment_flags_come_first_with_cargo_precedence(self):
        ours = packages.rust_flags()
        self.write_config(self.home / ".cargo", '[build]\nrustflags = ["--cfg=ignored"]\n')
        os.environ["RUSTFLAGS"] = " -Ctarget-cpu=x86-64-v2  --cfg wide "
        self.assertEqual(packages.rust_flags(), ["-Ctarget-cpu=x86-64-v2", "--cfg", "wide", *ours])
        os.environ[ENCODED] = '--cfg=name="two words"\x1f-Copt-level=2'
        self.assertEqual(packages.rust_flags(), ['--cfg=name="two words"', "-Copt-level=2", *ours])
        os.environ[ENCODED] = ""
        self.assertEqual(packages.rust_flags(), ours)

    def test_configured_flags_are_never_dropped_silently(self):
        for folder, name, text in (
                (self.home / ".cargo", "config.toml", 'build.rustflags = "--cfg=a"'),
                (self.root / ".cargo", "config", "[target.x86_64-pc-windows-msvc]\nrustflags = []"),
                (self.base / ".cargo", "config.toml", "[target.'cfg(windows)']\nrustflags = []")):
            with self.subTest(folder=folder.parent.name):
                self.write_config(folder, text, name)
                with self.assertRaisesRegex(ValueError, "RUSTFLAGS"):
                    packages.rust_flags()
                with patch.dict(os.environ, RUSTFLAGS=""):
                    packages.rust_flags()
                self.write_config(folder, "[build]\njobs = 2\n", name)
                packages.rust_flags()
        for name in ("CARGO_BUILD_RUSTFLAGS", "CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS"):
            with patch.dict(os.environ, {name: "--cfg=a"}), self.assertRaisesRegex(ValueError, name):
                packages.rust_flags()

    def test_only_cargo_processes_get_the_release_flags(self):
        os.environ["CARGO_INCREMENTAL"] = "1"
        os.environ["RUSTFLAGS"] = "--cfg=mine"
        expected = "\x1f".join(packages.rust_flags())
        before = dict(os.environ)
        seen = []

        def cargo(args, *, env, **_):
            self.assertEqual(dict(os.environ), before)
            seen.append((env[ENCODED], env["CARGO_INCREMENTAL"]))
            output = self.root / "target/release"
            output.mkdir(parents=True, exist_ok=True)
            for name in ("wayfinch.dll", "wayfinch.dll.lib"):
                (output / name).write_bytes(b"synthetic")

        kit = self.base / "kit"
        with patch.object(packages.subprocess, "run", cargo):
            packages.build(kit, packages.MODULES)
        self.assertEqual(seen, [(expected, "0")] * 3)
        self.assertEqual(dict(os.environ), before)

        def fail(args, **_):
            raise subprocess.CalledProcessError(1, args)

        with patch.object(packages.subprocess, "run", fail), \
                self.assertRaises(subprocess.CalledProcessError):
            packages.build(kit, ())
        self.assertEqual(dict(os.environ), before)


if __name__ == "__main__":
    unittest.main()
