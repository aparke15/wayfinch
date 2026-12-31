# SPDX-License-Identifier: MPL-2.0
"""Compile and run the isolated tests of Windows setup.

    python windows/test-setup.py [--only NAME] [--keep]

Uses the .NET Framework compiler and keys made for this run. Everything is
written to a new target/setup-tests/run-* folder. Nothing is installed or
registered. The windows open on desktops that are never shown.
windows/test-distribution.py covers whole installations separately.
"""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
import ctypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

from cryptography.hazmat.primitives.asymmetric import rsa

from distribute import ROOT, SETUP, compile_setup

TESTS = SETUP / "tests"
SCRATCH = ROOT / "target" / "setup-tests"
TIMEOUT = 600
WORKERS = 12
DEPLOYMENT_PARTS = 16  # At most the number of tests, or a part has none and fails.
# Each suite's main class, and the closing line that proves it ran and passed.
SUITES = {
    "RuntimeAccessTests": ("Wayfinch.Setup", r"All tests passed"),
    "PayloadTests": ("Wayfinch.Setup", r"[1-9]\d* passed, 0 failed"),
    "DeploymentTests": ("Wayfinch.Setup", r"All deployment tests passed"),
    "ProgramTests": ("Wayfinch.Setup", r"[1-9]\d* checks passed"),
    "WindowsShellTests": ("Wayfinch.Setup.Tests", r"[1-9]\d* Windows shell tests passed\."),
    "SetupFormTests": ("Wayfinch.Setup", r"[1-9]\d* checks, 0 failures"),
}


def encode(number, size=None):
    return base64.b64encode(number.to_bytes(size or (number.bit_length() + 7) // 8, "big")).decode("ascii")


def write_release_key(key, path):
    public = key.public_key().public_numbers()
    path.write_text("namespace Wayfinch.Setup { internal static class ReleaseKey {\n"
                    f'internal const string Modulus = "{encode(public.n)}";\n'
                    f'internal const string Exponent = "{encode(public.e)}";\n}} }}\n', encoding="ascii")
    return path


def key_xml(key):
    """The private key in the format that .NET Framework reads."""
    private = key.private_numbers()
    size, half = key.key_size // 8, key.key_size // 16
    values = (("Modulus", private.public_numbers.n, size), ("Exponent", private.public_numbers.e, None),
              ("P", private.p, half), ("Q", private.q, half), ("DP", private.dmp1, half), ("DQ", private.dmq1, half),
              ("InverseQ", private.iqmp, half), ("D", private.d, size))
    return "<RSAKeyValue>" + "".join(f"<{name}>{encode(value, length)}</{name}>"
                                     for name, value, length in values) + "</RSAKeyValue>"


def write_private_key(key, folder):
    """DeploymentTests starts itself again, so it needs a file. Only its owner can open the folder."""
    folder.mkdir()
    subprocess.run([str(Path(os.environ["SystemRoot"]) / "System32" / "icacls.exe"), str(folder),
                    "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F"], check=True, capture_output=True)
    path = folder / "test-key.xml"
    path.write_text(key_xml(key), encoding="ascii")
    return path


def build(run, name, release_key, label=None):
    folder = run / "bin" / (label or name)
    folder.mkdir(parents=True)
    return compile_setup(folder / f"{name}.exe", release_key, extra=[TESTS / f"{name}.cs"],
                         main=f"{SUITES[name][0]}.{name}", target="exe")


def execute(label, exe, args, success, stdin=""):
    """Run one test program. Return whether it passed, with its output."""
    started = time.monotonic()
    try:
        result = subprocess.run([str(exe), *map(str, args)], cwd=exe.parent, input=stdin.encode("ascii"),
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=TIMEOUT,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        text, problem = result.stdout, f"exit code {result.returncode}" if result.returncode else ""
    except subprocess.TimeoutExpired as error:
        text, problem = error.stdout or b"", f"no result after {TIMEOUT} seconds"
    output = text.decode("utf-8", "replace").strip()
    if not problem and not re.search(rf"^{success}\r?$", output, re.M):
        problem = "it did not report any passed tests"
    return label, output, problem, time.monotonic() - started


def report(result):
    label, output, problem, seconds = result
    print(f"\n{label} ({seconds:.0f} s)\n{output}", flush=True)
    if problem:
        print(f"FAILED {label}: {problem}", flush=True)
    return not problem


def run_suites(run, names):
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    release_key = write_release_key(key, run / "ReleaseKey.cs")
    with ThreadPoolExecutor(WORKERS) as pool:
        programs = {name: pool.submit(build, run, name, release_key) for name in names}
        if "PayloadTests" in names:
            weak_key = write_release_key(rsa.generate_private_key(public_exponent=65537, key_size=2048),
                                         run / "WeakReleaseKey.cs")
            weak = pool.submit(build, run, "PayloadTests", weak_key, "weak")
        programs = {name: program.result() for name, program in programs.items()}

        jobs = []
        for name in names:
            exe, success, folder = programs[name], SUITES[name][1], run / name
            if name in ("RuntimeAccessTests", "WindowsShellTests"):
                folder.mkdir()  # These two make their own folder inside it.
            if name == "PayloadTests":
                jobs.append((name, exe, [folder], success, key_xml(key)))
                # Setup checks its own key before it reads the manifest.
                package = run / "weak.wfu"
                with zipfile.ZipFile(package, "w") as archive:
                    archive.writestr("manifest.json", "{}")
                    archive.writestr("manifest.sig", bytes(256))
                jobs.append((f"{name}, short release key", weak.result(), ["--weak", package], success))
            elif name == "DeploymentTests":
                private = write_private_key(key, run / "key")
                jobs += [(f"{name}, part {part + 1} of {DEPLOYMENT_PARTS}", exe,
                          [run / f"deploy{part}", private, f"{part}/{DEPLOYMENT_PARTS}"],
                          rf"ok   Test\w+(?s:.*)^{success}") for part in range(DEPLOYMENT_PARTS)]
            elif name == "WindowsShellTests":
                # One process for each test in its source. The suite takes a name as its filter.
                source = (TESTS / f"{name}.cs").read_text(encoding="utf-8-sig")
                jobs += [(f"{name}, {test}", exe, [folder, test], success)
                         for test in re.findall(r'\bRun\("([^"]+)"', source)]
            elif name != "SetupFormTests":
                jobs.append((name, exe, [folder], success))
        passed = [report(result) for result in pool.map(lambda job: execute(*job), jobs)]
    # The form tests have short time limits, so nothing else runs beside them.
    if "SetupFormTests" in names:
        passed.append(report(execute("SetupFormTests", programs["SetupFormTests"], [run / "forms"],
                                     SUITES["SetupFormTests"][1])))
    return all(passed)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", choices=SUITES, metavar="NAME", help="run one suite: " + ", ".join(SUITES))
    parser.add_argument("--keep", action="store_true", help="keep the run folder, with the form screenshots")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Run the setup tests on Windows")
    if {path.stem for path in TESTS.glob("*Tests.cs")} != set(SUITES):
        parser.error("The suites in windows/setup/tests do not match the list in this script")

    SCRATCH.mkdir(parents=True, exist_ok=True)
    if SCRATCH.resolve() != SCRATCH:
        raise SystemExit("Refusing a redirected scratch folder")
    run = Path(tempfile.mkdtemp(prefix="run-", dir=SCRATCH))
    # Keep the compiler's and the tests' temporary files in the run folder too.
    (run / "temp").mkdir()
    os.environ["TEMP"] = os.environ["TMP"] = str(run / "temp")
    # Test programs inherit this, so a crash ends them without an error window.
    ctypes.windll.kernel32.SetErrorMode(0x0003)
    passed = False
    try:
        passed = run_suites(run, [args.only] if args.only else list(SUITES))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"error: {error}", file=sys.stderr)
    finally:
        shutil.rmtree(run / "key", ignore_errors=True)
        if args.keep:
            print(f"\nKept {run}")
        else:
            shutil.rmtree(run)
    if not passed:
        raise SystemExit("\nFAILED. Use --keep to look at the files.")
    print("\nSetup tests passed")


if __name__ == "__main__":
    main()
