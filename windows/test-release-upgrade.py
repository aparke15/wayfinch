# SPDX-License-Identifier: MPL-2.0
"""Upgrade between two finished Windows preview bundles in a disposable folder.

    python windows/test-release-upgrade.py OLD NEW [--browser] [--keep]

OLD and NEW are output folders of windows/distribute.py, or their ZIPs. They
need different builds and the same signing key. The private key isn't used: the
public one is read from the shipped setup and must match both signatures.

The shipped setups only run with --verify. A separate driver, compiled from this
checkout's setup sources, performs the install, update, rollback and uninstall
with a fake Windows shell in a new target/dist-release-upgrade/run-* folder.
There is no option for another folder. No browser starts without --browser.
"""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

import distribute
from packages import ROOT, digest

SCRATCH = ROOT / "target" / "dist-release-upgrade"
DRIVER = ROOT / "windows" / "setup" / "tests" / "ReleaseUpgrade.cs"
EXPONENT = "AQAB"
# Base64 of an RSA modulus of at least 3072 bits, as a C# string constant.
MODULUS = re.compile(rb"(?:[A-Za-z0-9+/]\x00){510,1400}(?:=\x00){0,2}")


class Failure(Exception):
    pass


def check(condition, message):
    if not condition:
        raise Failure(message)


def unpack(path, folder):
    """Extract only the three known files of a preview ZIP."""
    with zipfile.ZipFile(path) as archive:
        check(sorted(archive.namelist()) == sorted(distribute.BUNDLE), f"{path.name} has unexpected contents")
        folder.mkdir()
        for name in distribute.BUNDLE:
            with archive.open(name) as source, (folder / name).open("xb") as target:
                shutil.copyfileobj(source, target, distribute.CHUNK)


def check_archive(folder):
    """A build output also holds the ZIP people receive. It must match the loose files."""
    archive, checksum = folder / distribute.ZIP_NAME, folder / distribute.CHECKSUM_NAME
    check(archive.is_file() and checksum.is_file(), f"{folder.name} has no ZIP and checksum")
    check(checksum.read_text(encoding="ascii") == f"{digest(archive)} *{archive.name}\n",
          f"{archive.name} does not match its checksum")
    with zipfile.ZipFile(archive) as file:
        check(sorted(file.namelist()) == sorted(distribute.BUNDLE), f"{archive.name} has unexpected contents")
        for name in distribute.BUNDLE:
            with file.open(name) as entry:
                check(hashlib.file_digest(entry, "sha256").hexdigest() == digest(folder / name),
                      f"{archive.name} holds a different {name}")


def pinned_key(program, manifest, signature):
    """Return the modulus compiled into setup that verifies this manifest."""
    check(EXPONENT.encode("utf-16-le") in program, "The shipped setup has no recognizable release key")
    for text in {match[0].decode("utf-16-le") for match in MODULUS.finditer(program)}:
        try:
            number = int.from_bytes(base64.b64decode(text, validate=True), "big")
            key = rsa.RSAPublicNumbers(65537, number).public_key()
            key.verify(signature, manifest, padding.PKCS1v15(), hashes.SHA256())
        except (ValueError, InvalidSignature):
            continue
        if number.bit_length() >= 3072:
            return text
    raise Failure("The key in the shipped setup did not sign the package beside it")


def inspect(folder):
    """Check what ships: the setup beside the package is the signed one inside it."""
    for name in distribute.BUNDLE:
        check((folder / name).is_file(), f"{folder} has no {name}")
    program = (folder / distribute.SETUP_NAME).read_bytes()
    with zipfile.ZipFile(folder / distribute.PACKAGE_NAME) as package:
        raw = package.read("manifest.json")
        modulus = pinned_key(program, raw, package.read("manifest.sig"))
        check(distribute.SETUP_ENTRY in package.namelist(), "The package does not include setup")
        check(package.getinfo(distribute.SETUP_ENTRY).file_size == len(program) and
              package.read(distribute.SETUP_ENTRY) == program, "The packaged setup differs from WayfinchSetup.exe")
    manifest = json.loads(raw)
    listed = [file for file in manifest["files"] if file["path"] == distribute.SETUP_ENTRY]
    check([(file["size"], file["sha256"]) for file in listed] ==
          [(len(program), digest(folder / distribute.SETUP_NAME))], "The manifest lists a different setup")
    return {"folder": folder, "modulus": modulus, "build": manifest["build"], "version": manifest["version"]}


def verify(setup, package):
    """Run a shipped setup in its only mode without a window. It changes nothing."""
    command = [str(setup["folder"] / distribute.SETUP_NAME), "--verify", str(package["folder"] / distribute.PACKAGE_NAME)]
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=300,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    expected = f"Valid Wayfinch package {package['version']} (build {package['build']})"
    check(result.returncode == 0 and result.stdout.strip() == expected,
          f"Setup {setup['build']} did not accept package {package['build']} (exit code {result.returncode}): "
          f"{(result.stdout + result.stderr).strip()}")
    return f"ok    shipped setup {setup['build']} verifies package {package['build']}"


def compile_driver(run, modulus):
    key = run / "ReleaseKey.cs"
    key.write_text("// Public key read from the shipped setup.\n"
                   "namespace Wayfinch.Setup\n{\n    internal static class ReleaseKey\n    {\n"
                   f'        internal const string Modulus = "{modulus}";\n'
                   f'        internal const string Exponent = "{EXPONENT}";\n    }}\n}}\n', encoding="ascii")
    return distribute.compile_setup(run / "ReleaseUpgrade.exe", key, extra=[DRIVER],
                                    main="Wayfinch.Setup.Tests.ReleaseUpgrade", target="exe")


def fingerprint(folder):
    return {name: digest(folder / name) for name in distribute.BUNDLE}


def test(run, sources, browser, keep):
    folders = []
    for label, source in zip(("old", "new"), sources):
        if source.is_dir():
            folders.append(source)
        else:
            unpack(source, run / label)
            folders.append(run / label)
    before = [fingerprint(folder) for folder in folders]
    old, new = map(inspect, folders)
    check(old["modulus"] == new["modulus"], "The bundles were signed with different keys")
    check(old["build"] < new["build"], f"NEW needs a higher build than OLD, got {old['build']} and {new['build']}")
    print(f"ok    builds {old['build']} and {new['build']} each carry their own setup under one key", flush=True)

    # Independent reads. Running them together saves minutes on real bundles.
    with ThreadPoolExecutor(4) as pool:
        driver = pool.submit(compile_driver, run, old["modulus"])
        archives = [pool.submit(check_archive, source) for source in sources if source.is_dir()]
        checks = [pool.submit(verify, setup, package) for setup in (old, new) for package in (old, new)]
        for done in checks:
            print(done.result(), flush=True)
        for done in archives:
            done.result()
        exe = driver.result()
    print("ok    any ZIPs in the output folders match their loose files", flush=True)

    installed = run / "pc" / "Local" / "Programs" / "Wayfinch Development" / "Current" / "browser"

    def step(name):
        subprocess.run([str(exe), name, *map(str, folders)], check=True, timeout=1800)

    def start():
        # The sandbox check uses its own profile and the installed files as they are.
        if browser:
            subprocess.run(["node", str(ROOT / "windows" / "test-browser.mjs"), str(installed), "sandbox"],
                           check=True, timeout=600)

    step("install")
    step("update")
    start()
    step("options")
    if keep:
        print(f"\nInstalled browser: {installed}\nUse it only with a --user-data-dir inside {run}")
    else:
        step("rollback")
        start()
        step("return")
        step("uninstall")
    check([fingerprint(folder) for folder in folders] == before, "The test changed a source bundle")
    print("ok    the source bundles are unchanged")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("old", type=Path, help="output folder or ZIP of the older build")
    parser.add_argument("new", type=Path, help="output folder or ZIP of the newer build")
    parser.add_argument("--browser", action="store_true",
                        help="also start the installed browser, headless, with a disposable profile")
    parser.add_argument("--keep", action="store_true",
                        help="stop after the update and keep the isolated installation. A failed run is always kept")
    args = parser.parse_args()
    sources = [path.resolve() for path in (args.old, args.new)]
    for path in sources:
        if not (path.is_dir() or path.is_file() and path.suffix.lower() == ".zip"):
            parser.error(f"Not an output folder or ZIP: {path}")

    SCRATCH.mkdir(parents=True, exist_ok=True)
    if SCRATCH.resolve() != SCRATCH:
        raise SystemExit("Refusing a redirected scratch folder")
    run = Path(tempfile.mkdtemp(prefix="run-", dir=SCRATCH))
    error = None
    try:
        (run / "disposable.txt").write_text("Made by windows/test-release-upgrade.py. Safe to delete.\n",
                                            encoding="ascii")
        test(run, sources, args.browser, args.keep)
    except subprocess.CalledProcessError as failure:
        error = f"{Path(failure.cmd[0]).name} {failure.cmd[1]} failed with exit code {failure.returncode}"
    except (Failure, ValueError, KeyError, OSError, zipfile.BadZipFile, subprocess.TimeoutExpired) as failure:
        error = str(failure)
    finally:
        if args.keep or error:
            print(f"Kept {run}")
        else:
            shutil.rmtree(run)
    if error:
        raise SystemExit(f"FAILED: {error}")
    print("Release upgrade tests passed")


if __name__ == "__main__":
    main()
