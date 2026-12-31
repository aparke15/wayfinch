# SPDX-License-Identifier: MPL-2.0
"""Install, update, roll back and uninstall signed packages with the real setup code.

    python windows/test-distribution.py [--only NAME]
    python windows/test-distribution.py --real-kit KIT [--keep]

Everything happens in a new target/dist-lifecycle/run-* folder with a key made
for that run and a fake Windows shell. There is no option for another folder.
The kit is only read. It must be clean, without a profile or active modules.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

from packages import MODULES, ROOT, digest
from release_package import create_development_key, write_package, write_public_key

SETUP = ROOT / "windows" / "setup"
SCRATCH = ROOT / "target" / "dist-lifecycle"
CSC = Path(os.environ["SystemRoot"]) / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe"
REFERENCES = ("System.dll", "System.Core.dll", "System.IO.Compression.dll", "System.IO.Compression.FileSystem.dll")
# Everything except the window, the entry point and the real Windows shell.
SOURCES = ("AssemblyInfo.cs", "Contracts.cs", "Deployment*.cs", "Payload*.cs", "RuntimeAccess*.cs")
KIT = {"browser", "packages", "catalog.json", "package_hashes.h", "wayfinch.dll", "wayfinch.dll.lib"}


def compile_driver(run, key):
    write_public_key(key, run / "ReleaseKey.cs")
    exe = run / "Lifecycle.exe"
    sources = [file for pattern in SOURCES for file in sorted(SETUP.glob(pattern))]
    subprocess.run([str(CSC), "/nologo", "/langversion:5", "/platform:x64", "/target:exe", "/optimize+",
                    "/main:Wayfinch.Setup.Tests.Lifecycle", f"/out:{exe}", *(f"/r:{name}" for name in REFERENCES),
                    *map(str, sources), str(SETUP / "tests" / "Lifecycle.cs"), str(run / "ReleaseKey.cs")], check=True)
    return exe


def synthetic_kit(kit, exe, label, modules=MODULES):
    """A tiny kit of runnable x64 files. The label makes every file differ."""
    image = exe.read_bytes()
    browser = kit / "browser"
    (browser / "locales").mkdir(parents=True)
    for name in ("wayfinch.exe", "wayfinch.dll", "chrome.dll", "chrome_elf.dll"):
        (browser / name).write_bytes(image + f"{name} {label}".encode())
    for name in ("resources.pak", "icudtl.dat", "locales/en-US.pak"):
        (browser / name).write_text(f"{name} {label}", encoding="ascii")
    pins = {"base": digest(browser / "wayfinch.dll")}
    for name in modules:
        file = kit / "packages" / f"{name}.dll"
        file.parent.mkdir(exist_ok=True)
        file.write_bytes(image + f"{name} {label}".encode())
        pins[name] = digest(file)
    (kit / "catalog.json").write_text(json.dumps(pins), encoding="ascii")


def rewrite(source, output, change):
    """Copy a package entry by entry, letting change() alter the dict of contents."""
    with zipfile.ZipFile(source) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    change(entries)
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            archive.writestr(zipfile.ZipInfo(name), data)


def bad_packages(run, good, foreign):
    """Altered copies of build 2. Setup must refuse each one."""
    bad = run / "bad"
    bad.mkdir()
    shutil.move(foreign, bad / "other-key.wfu")
    altered = "browser/chrome.dll"

    def flip(name):
        return lambda entries: entries.update({name: entries[name][:-1] + bytes([entries[name][-1] ^ 1])})

    changes = {
        "altered-file": flip(altered),
        "altered-module": flip("packages/recall.dll"),
        "altered-signature": flip("manifest.sig"),
        # Still valid JSON, so only the signature can give it away.
        "altered-build": lambda entries: entries.update(
            {"manifest.json": entries["manifest.json"].replace(b'"build":2', b'"build":9')}),
        "unsigned": lambda entries: entries.pop("manifest.sig"),
        "missing-file": lambda entries: entries.pop(altered),
        "extra-file": lambda entries: entries.update({"browser/extra.dll": b"extra"}),
        "escaping-file": lambda entries: entries.update({"../escaped.txt": b"escaped"}),
    }
    for name, change in changes.items():
        rewrite(good, bad / f"{name}.wfu", change)
    data = good.read_bytes()
    (bad / "truncated.wfu").write_bytes(data[:len(data) // 2])
    (bad / "not-a-package.wfu").write_bytes(b"not a package")


def synthetic(run, exe, key, notices, only):
    packages = run / "synthetic"
    packages.mkdir()
    # Lifecycle.cs relies on these builds. The fifth has no optional modules.
    for build, name, modules in ((1, "1", MODULES), (2, "2", MODULES), (3, "3", MODULES),
                                 (3, "3-other", MODULES), (4, "4", MODULES), (5, "5", ())):
        kit = run / "kits" / name
        synthetic_kit(kit, exe, name, modules)
        write_package(kit, notices, key, packages / f"{name}.wfu", build, f"0.1.0.{build}")
    other = run / "other.key"
    create_development_key(other)
    write_package(run / "kits" / "2", notices, other, run / "other.wfu", 2, "0.1.0.2")
    bad_packages(run, packages / "2.wfu", run / "other.wfu")
    subprocess.run([str(exe), "synthetic", *([only] if only else [])], check=True)


def snapshot(kit):
    return {str(path.relative_to(kit)): (path.stat().st_size, path.stat().st_mtime_ns, digest(path))
            for path in sorted(kit.rglob("*")) if path.is_file()}


def real(run, exe, key, notices, kit, keep, browser):
    before = snapshot(kit)
    packages = run / "real"
    packages.mkdir()
    with ThreadPoolExecutor() as pool:
        for result in [pool.submit(write_package, kit, notices, key, packages / f"{build}.wfu", build,
                                   f"0.1.0.{build}") for build in (1, 2)]:
            result.result()
    print("ok    packed two builds of the real kit", flush=True)
    installed = run / "pc" / "real" / "Local" / "Programs" / "Wayfinch Development" / "Current" / "browser"

    def step(*args):
        subprocess.run([str(exe), *args], check=True)

    def start(build):
        """Start the installed browser with its default sandbox, then check its files again."""
        if browser:
            subprocess.run(["node", str(ROOT / "windows" / "test-browser.mjs"), str(installed), "sandbox"], check=True)
        step("real-check", str(build))

    step("real-install")
    start(1)
    step("real-update")
    start(2)
    if keep:
        print(f"\nInstalled browser: {installed}\nUse it only with a --user-data-dir inside {run}")
    else:
        step("real-rollback")
        start(1)
        step("real-uninstall")
    if snapshot(kit) != before:
        raise SystemExit("The test changed the source kit")
    print("ok    the source kit is unchanged")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", metavar="NAME", help="run only the synthetic tests with NAME in their name")
    parser.add_argument("--real-kit", type=Path, metavar="KIT", help="also test this full browser kit")
    parser.add_argument("--notices", type=Path, help="notices for the real packages, instead of a placeholder")
    parser.add_argument("--no-browser", action="store_true", help="do not start the real browser")
    parser.add_argument("--keep", action="store_true",
                        help="keep the run folder, with the real browser installed and updated")
    args = parser.parse_args()
    if (args.notices or args.no_browser) and not args.real_kit:
        parser.error("--notices and --no-browser need --real-kit")
    if args.real_kit:
        # Look at names only, so that a profile in the kit is never read.
        kit = args.real_kit
        if not (kit / "catalog.json").is_file():
            parser.error(f"No kit at {kit}")
        if (kit / "browser" / "wayfinch-modules").exists() or {path.name for path in kit.iterdir()} - KIT:
            parser.error("Pass a clean kit, without a profile, active modules or other files")

    SCRATCH.mkdir(parents=True, exist_ok=True)
    if SCRATCH.resolve() != SCRATCH:
        raise SystemExit("Refusing a redirected scratch folder")
    run = Path(tempfile.mkdtemp(prefix="run-", dir=SCRATCH))
    passed = False
    try:
        (run / "disposable.txt").write_text("Made by windows/test-distribution.py. Safe to delete.\n", encoding="ascii")
        notices = run / "notices"
        notices.mkdir()
        (notices / "test.txt").write_text("Test package. Not for distribution.\n", encoding="ascii")
        key = run / "test.key"
        create_development_key(key)
        exe = compile_driver(run, key)
        synthetic(run, exe, key, notices, args.only)
        if args.real_kit:
            real(run, exe, key, (args.notices or notices).resolve(), args.real_kit.resolve(), args.keep,
                 not args.no_browser)
        passed = True
    except subprocess.CalledProcessError as error:
        print(f"{Path(error.cmd[0]).name} failed with exit code {error.returncode}", file=sys.stderr)
    finally:
        if args.keep:
            print(f"Kept {run}")
        else:
            shutil.rmtree(run)
    if not passed:
        raise SystemExit("FAILED. Use --keep to look at the files.")
    print("Distribution tests passed")


if __name__ == "__main__":
    main()
